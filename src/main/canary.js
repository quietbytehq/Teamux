// src/main/canary.js
// Main-process side of the selector canary: accepts only known feature ids from the Teams preload
// and logs each one once per app session. Nothing is stored or sent anywhere.

const KNOWN_CANARY_FEATURES = Object.freeze(['call-controls', 'app-bar', 'theme-layout']);

function isKnownCanaryFeature(featureId) {
  return typeof featureId === 'string' && KNOWN_CANARY_FEATURES.includes(featureId);
}

function createCanaryLogger(log = (line) => console.warn(line)) {
  const seen = new Set();
  return function reportCanary(featureId) {
    if (!isKnownCanaryFeature(featureId) || seen.has(featureId)) return false;
    seen.add(featureId);
    log(`[Teamux Canary] ${featureId}: selector not found (Teams may have changed; this feature may need an update)`);
    return true;
  };
}

module.exports = {
  KNOWN_CANARY_FEATURES,
  isKnownCanaryFeature,
  createCanaryLogger
};
