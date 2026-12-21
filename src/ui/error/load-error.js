// src/ui/error/load-error.js
// Renders main-frame load errors safely (textContent only) and provides one-click retry.

(function () {
  const DEFAULT_TEAMS_URL = 'https://teams.cloud.microsoft/';
  const params = new URLSearchParams(window.location.search);

  const rawUrl = params.get('url') || DEFAULT_TEAMS_URL;
  const rawCode = params.get('code') || '';
  const rawDesc = params.get('desc') || 'Network connection failed';

  const codeNum = parseInt(rawCode, 10);
  const hasCode = !Number.isNaN(codeNum);

  let safeRetryUrl = DEFAULT_TEAMS_URL;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') {
      safeRetryUrl = parsed.toString();
    }
  } catch (_) {}

  const summaryEl = document.getElementById('error-summary');
  const urlEl = document.getElementById('error-url');
  const badgeEl = document.getElementById('error-badge');
  const certHintEl = document.getElementById('cert-hint');
  const retryBtn = document.getElementById('btn-retry');
  const homeBtn = document.getElementById('btn-home');

  if (summaryEl) {
    summaryEl.textContent = hasCode ? `${rawDesc} (${codeNum})` : rawDesc;
  }
  if (urlEl) {
    try {
      const parsedDisplay = new URL(safeRetryUrl);
      urlEl.textContent = `${parsedDisplay.origin}${parsedDisplay.pathname}`;
    } catch (_) {
      urlEl.textContent = DEFAULT_TEAMS_URL;
    }
  }

  // Chromium net errors -200 through -299 are certificate validation errors
  const isCertError = hasCode && codeNum <= -200 && codeNum >= -299;
  if (isCertError) {
    if (badgeEl) badgeEl.textContent = 'TLS Certificate Error';
    if (certHintEl) certHintEl.style.display = 'block';
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      window.location.replace(safeRetryUrl);
    });
    retryBtn.focus();
  }

  if (homeBtn) {
    homeBtn.addEventListener('click', () => {
      window.location.replace(DEFAULT_TEAMS_URL);
    });
  }
})();
