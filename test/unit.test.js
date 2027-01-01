// test/unit.test.js
// Fast pure-Node unit tests for origin/media/subframe security policy and User-Agent / Client Hints parity.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TRUSTED_DOMAINS,
  EMBED_ONLY_DOMAINS,
  EMBED_TRUSTED_DOMAINS,
  MEDIA_TRUSTED_DOMAINS,
  isTrustedOrigin,
  isEmbeddableOrigin,
  isTeamsAppOrigin,
  isMediaPermissionOrigin,
  checkPermissionAllowed,
  isFrameUrlAllowedForSubframe
} = require('../src/main/security-policy');

const {
  CHROME_VERSION,
  CHROME_MAJOR,
  SEC_CH_UA_HEADER,
  USER_AGENT_BRANDS,
  USER_AGENT_URL_PATTERNS,
  buildChromeUserAgent,
  buildSecChUaHeader
} = require('../src/main/user-agent');

test('isTrustedOrigin accepts all required Microsoft Teams & auth hosts over HTTPS', () => {
  const validUrls = [
    'https://teams.cloud.microsoft/',
    'https://teams.microsoft.com/v2/',
    'https://teams.live.com/',
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    'https://login.live.com/oauth20_authorize.srf',
    'https://res.cdn.office.net/assets/app.js',
    'https://statics.teams.cdn.office.net/evergreen-assets/sdk.js',
    'https://aadcdn.msftauth.net/ests/content'
  ];

  for (const url of validUrls) {
    assert.equal(isTrustedOrigin(url), true, `Expected trusted URL to pass: ${url}`);
  }

  for (const domain of TRUSTED_DOMAINS) {
    assert.equal(isTrustedOrigin(`https://${domain}/path`), true, `Root domain should pass: ${domain}`);
    assert.equal(isTrustedOrigin(`https://sub.${domain}/path`), true, `Subdomain should pass: sub.${domain}`);
  }
});

test('isTrustedOrigin rejects HTTP, unsafe schemes, malformed URLs, and lookalike domains', () => {
  const invalidUrls = [
    '',
    null,
    undefined,
    'not-a-url',
    'http://teams.cloud.microsoft/',
    'http://login.microsoftonline.com/',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://example.com/',
    'https://evil-teams.microsoft.evil.com/',
    'https://teams.cloud.microsoft.evil.com/',
    'https://myoffice.net/',
    'https://fakeskype.com/',
    'https://evilmsecnd.net/',
    'https://notmsftidentity.com/',
    'https://evil-microsoftazuread-sso.com/'
  ];

  for (const url of invalidUrls) {
    assert.equal(isTrustedOrigin(url), false, `Expected untrusted URL to be rejected: ${String(url)}`);
  }
});

test('media permissions are strictly limited to the three Teams origins', () => {
  for (const domain of MEDIA_TRUSTED_DOMAINS) {
    assert.equal(isMediaPermissionOrigin(`https://${domain}/`), true);
    assert.equal(checkPermissionAllowed('media', `https://${domain}/`), true);
    assert.equal(checkPermissionAllowed('display-capture', `https://app.${domain}/`), true);
    assert.equal(checkPermissionAllowed('notifications', `https://${domain}/`), true);
  }

  const nonMediaTrusted = [
    'https://www.office.com/',
    'https://outlook.office365.com/',
    'https://res.cdn.office.net/',
    'https://login.microsoftonline.com/',
    'https://contoso.sharepoint.com/',
    'https://api.scheduler.skype.com/',
    'https://msecnd.net/',
    'https://autologon.microsoftazuread-sso.com/',
    'https://msftidentity.com/'
  ];

  for (const url of nonMediaTrusted) {
    assert.equal(isMediaPermissionOrigin(url), false, `Non-Teams host must not get media origin status: ${url}`);
    assert.equal(checkPermissionAllowed('media', url), false, `Media denied for ${url}`);
    assert.equal(checkPermissionAllowed('display-capture', url), false, `Display capture denied for ${url}`);
    assert.equal(checkPermissionAllowed('notifications', url), false, `Notifications denied for ${url}`);
    assert.equal(checkPermissionAllowed('fullscreen', url), true, `Basic fullscreen allowed for trusted ${url}`);
  }

  assert.equal(checkPermissionAllowed('fullscreen', 'https://example.com/'), false);
});

test('subframe allowlist permits about:blank, blob:, data:, and trusted HTTPS URLs only', () => {
  assert.equal(isFrameUrlAllowedForSubframe('about:blank'), true);
  assert.equal(isFrameUrlAllowedForSubframe('blob:https://teams.cloud.microsoft/1234'), true);
  assert.equal(isFrameUrlAllowedForSubframe('data:text/html,<h1>ok</h1>'), true);
  assert.equal(isFrameUrlAllowedForSubframe('https://teams.cloud.microsoft/'), true);
  assert.equal(isFrameUrlAllowedForSubframe('https://login.microsoftonline.com/'), true);

  assert.equal(isFrameUrlAllowedForSubframe('https://example.com/'), false);
  assert.equal(isFrameUrlAllowedForSubframe('http://teams.cloud.microsoft/'), false);
  assert.equal(isFrameUrlAllowedForSubframe('javascript:alert(1)'), false);
  assert.equal(isFrameUrlAllowedForSubframe(''), false);
});

test('user-agent and Client Hints configuration stays consistent and covers all trusted domains including skype.com', () => {
  assert.match(CHROME_VERSION, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(CHROME_MAJOR, CHROME_VERSION.split('.')[0]);

  const winUa = buildChromeUserAgent('win32', CHROME_VERSION);
  const linuxUa = buildChromeUserAgent('linux', CHROME_VERSION);
  assert.ok(winUa.includes(`Windows NT 10.0; Win64; x64`) && winUa.includes(`Chrome/${CHROME_VERSION}`));
  assert.ok(linuxUa.includes(`X11; Linux x86_64`) && linuxUa.includes(`Chrome/${CHROME_VERSION}`));

  const expectedHeader = buildSecChUaHeader(CHROME_MAJOR);
  assert.equal(SEC_CH_UA_HEADER, expectedHeader);
  assert.deepEqual(USER_AGENT_BRANDS, [
    { brand: 'Chromium', version: CHROME_MAJOR },
    { brand: 'Google Chrome', version: CHROME_MAJOR },
    { brand: 'Not_A Brand', version: '24' }
  ]);
  assert.ok(SEC_CH_UA_HEADER.includes(`"Chromium";v="${CHROME_MAJOR}"`));
  assert.ok(SEC_CH_UA_HEADER.includes(`"Google Chrome";v="${CHROME_MAJOR}"`));
  assert.ok(SEC_CH_UA_HEADER.includes('"Not_A Brand";v="24"'));

  // Every top-level and embedded domain (including skype.com) must be covered by a pattern in user-agent.js
  const patternDomains = USER_AGENT_URL_PATTERNS.map((p) => p.replace(/^\*:\/\/\*\./, '').replace(/\/\*$/, ''));
  for (const domain of EMBED_TRUSTED_DOMAINS) {
    assert.ok(
      patternDomains.some((pd) => domain === pd || domain.endsWith(`.${pd}`)),
      `USER_AGENT_URL_PATTERNS does not cover ${domain}`
    );
  }
});

test('top-level pages are limited to Teams and Microsoft sign-in; broad Microsoft hosts are iframe-only', () => {
  const topLevelOk = [
    'https://teams.cloud.microsoft/',
    'https://teams.microsoft.com/l/meetup-join/19%3ameeting',
    'https://teams.live.com/v2/',
    'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    'https://device.login.microsoftonline.com/',
    'https://login.microsoft.com/',
    'https://login.live.com/oauth20_authorize.srf',
    'https://account.live.com/proofs/Add',
    'https://mysignins.microsoft.com/register',
    'https://autologon.microsoftazuread-sso.com/',
    'https://aadcdn.msftauth.net/ests/content',
    'https://statics.teams.cdn.office.net/evergreen-assets/sdk.js'
  ];
  for (const url of topLevelOk) {
    assert.equal(isTrustedOrigin(url), true, `Expected top-level allowed: ${url}`);
    assert.equal(isEmbeddableOrigin(url), true, `Expected embeddable: ${url}`);
  }

  const embedOnly = [
    'https://contoso.sharepoint.com/sites/x/SitePages/login.aspx',
    'https://contoso-my.sharepoint.com/personal/a/Documents/f.docx',
    'https://onedrive.live.com/?id=1',
    'https://outlook.live.com/mail/',
    'https://www.office.com/',
    'https://outlook.office.com/calendar/',
    'https://www.microsoft.com/',
    'https://forms.office.com/r/abc',
    'https://loop.cloud.microsoft/p/x',
    'https://customer.vo.msecnd.net/page.html',
    'https://web.skype.com/',
    'https://usc-word-edit.officeapps.live.com/we/wordeditorframe.aspx'
  ];
  for (const url of embedOnly) {
    assert.equal(isTrustedOrigin(url), false, `Expected NOT allowed as a top-level page: ${url}`);
    assert.equal(isEmbeddableOrigin(url), true, `Expected allowed inside Teams as an iframe: ${url}`);
    assert.equal(isFrameUrlAllowedForSubframe(url), true, `Expected subframe allowed: ${url}`);
  }

  for (const url of ['https://example.com/', 'https://sharepoint.com.evil.com/', 'http://contoso.sharepoint.com/']) {
    assert.equal(isEmbeddableOrigin(url), false, `Expected rejected everywhere: ${url}`);
  }

  for (const d of EMBED_ONLY_DOMAINS) {
    assert.equal(TRUSTED_DOMAINS.includes(d), false, `${d} must not be a top-level domain`);
  }
});

test('start, launch and settings URLs accept only the three Teams web apps', () => {
  for (const domain of MEDIA_TRUSTED_DOMAINS) {
    assert.equal(isTeamsAppOrigin(`https://${domain}/`), true);
  }
  for (const url of ['https://login.microsoftonline.com/', 'https://contoso.sharepoint.com/', 'https://statics.teams.cdn.office.net/', 'http://teams.cloud.microsoft/']) {
    assert.equal(isTeamsAppOrigin(url), false, `Expected rejected as a start URL: ${url}`);
  }
});

test('Teams static CDN is embeddable only, and lookalikes are refused', () => {
  const url = 'https://teams.public.onecdn.static.microsoft/teams-modular-packages/x.html';
  assert.equal(isFrameUrlAllowedForSubframe(url), true);
  assert.equal(isTrustedOrigin(url), false, 'never a whole page');
  assert.equal(isMediaPermissionOrigin(url), false, 'no camera or microphone');
  for (const bad of ['https://static.microsoft/', 'https://other.static.microsoft/', 'https://public.onecdn.static.microsoft.evil.com/', 'https://evilpublic.onecdn.static.microsoft/', 'http://teams.public.onecdn.static.microsoft/']) {
    assert.equal(isFrameUrlAllowedForSubframe(bad), false, bad);
  }
});

test('only the Teams apps may keep the screen awake', () => {
  assert.equal(checkPermissionAllowed('screen-wake-lock', 'https://teams.cloud.microsoft/'), true);
  assert.equal(checkPermissionAllowed('screen-wake-lock', 'https://contoso.sharepoint.com/'), false);
  assert.equal(checkPermissionAllowed('window-management', 'https://teams.cloud.microsoft/'), false);
});
