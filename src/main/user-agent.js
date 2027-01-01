// src/main/user-agent.js
// Configures User-Agent and Client Hints to ensure Microsoft Teams
// fully enables HD calling, camera, and screen sharing on Linux and Windows.

const CHROME_VERSION = process.versions.chrome || '131.0.0.0';
const CHROME_MAJOR = CHROME_VERSION.split('.')[0] || '131';

function buildChromeUserAgent(platform = process.platform, chromeVersion = CHROME_VERSION) {
  const isWin = platform === 'win32';
  return isWin
    ? `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
    : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
}

function buildSecChUaHeader(chromeMajor = CHROME_MAJOR) {
  return `"Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}", "Not_A Brand";v="24"`;
}

const IS_WIN = process.platform === 'win32';
const CHROME_UA = buildChromeUserAgent(process.platform, CHROME_VERSION);
const CH_PLATFORM = IS_WIN ? '"Windows"' : '"Linux"';
const SEC_CH_UA_HEADER = buildSecChUaHeader(CHROME_MAJOR);
const USER_AGENT_BRANDS = Object.freeze([
  { brand: 'Chromium', version: CHROME_MAJOR },
  { brand: 'Google Chrome', version: CHROME_MAJOR },
  { brand: 'Not_A Brand', version: '24' }
]);
const USER_AGENT_URL_PATTERNS = Object.freeze([
  '*://*.teams.microsoft.com/*',
  '*://*.teams.cloud.microsoft/*',
  '*://*.cloud.microsoft/*',
  '*://*.teams.live.com/*',
  '*://*.microsoft.com/*',
  '*://*.microsoftonline.com/*',
  '*://*.live.com/*',
  '*://*.office.com/*',
  '*://*.office365.com/*',
  '*://*.office.net/*',
  '*://*.msecnd.net/*',
  '*://*.public.onecdn.static.microsoft/*',
  '*://*.microsoftazuread-sso.com/*',
  '*://*.msftidentity.com/*',
  '*://*.sharepoint.com/*',
  '*://*.skype.com/*',
  '*://*.msftauth.net/*'
]);

function setupUserAgent(session) {
  session.setUserAgent(CHROME_UA);

  const filter = {
    urls: [...USER_AGENT_URL_PATTERNS]
  };

  session.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const requestHeaders = Object.assign({}, details.requestHeaders);
    requestHeaders['User-Agent'] = CHROME_UA;
    requestHeaders['Sec-CH-UA'] = SEC_CH_UA_HEADER;
    requestHeaders['Sec-CH-UA-Mobile'] = '?0';
    requestHeaders['Sec-CH-UA-Platform'] = CH_PLATFORM;

    callback({ requestHeaders });
  });
}

module.exports = {
  CHROME_VERSION,
  CHROME_MAJOR,
  CHROME_UA,
  SEC_CH_UA_HEADER,
  USER_AGENT_BRANDS,
  USER_AGENT_URL_PATTERNS,
  buildChromeUserAgent,
  buildSecChUaHeader,
  setupUserAgent
};
