// test/unit.test.js
// Fast pure-Node unit tests for origin/media/subframe security policy and User-Agent / Client Hints parity.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TRUSTED_DOMAINS,
  MEDIA_TRUSTED_DOMAINS,
  isTrustedOrigin,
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

  // Every domain in TRUSTED_DOMAINS (including skype.com) must have a matching pattern in user-agent.js
  for (const domain of TRUSTED_DOMAINS) {
    assert.ok(
      USER_AGENT_URL_PATTERNS.includes(`*://*.${domain}/*`),
      `USER_AGENT_URL_PATTERNS is missing *://*.${domain}/*`
    );
  }
});
