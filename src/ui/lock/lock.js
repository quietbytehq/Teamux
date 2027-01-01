// src/ui/lock/lock.js
const hint = document.getElementById('hint');
const form = document.getElementById('form');
const pin = document.getElementById('pin');
const message = document.getElementById('message');
const unlock = document.getElementById('unlock');
const forgot = document.getElementById('forgot');

let hasPin = false;
let waitUntil = 0;
let timer = null;

function formatWait(ms) {
  const total = Math.ceil(ms / 1000);
  if (total < 60) return `${total} s`;
  return `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')} s`;
}

function startWait(ms) {
  waitUntil = Date.now() + ms;
  clearInterval(timer);
  const tick = () => {
    const left = waitUntil - Date.now();
    const waiting = left > 0;
    unlock.disabled = waiting;
    pin.disabled = waiting;
    if (waiting) {
      message.textContent = `Too many wrong PINs. Try again in ${formatWait(left)}.`;
    } else {
      clearInterval(timer);
      message.textContent = '';
      if (hasPin) pin.focus();
    }
  };
  timer = setInterval(tick, 500);
  tick();
}

async function init() {
  const state = await window.lockAPI.getState();
  if (!state) return;
  hasPin = state.hasPin;
  pin.hidden = !hasPin;
  forgot.hidden = !hasPin;
  hint.textContent = hasPin ? 'Enter your PIN to continue.' : 'Anyone can open this. To ask for a PIN, set one in File > Preferences / Settings.';
  if (state.retryAfterMs > 0) startWait(state.retryAfterMs);
  else (hasPin ? pin : unlock).focus();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (unlock.disabled) return;
  unlock.disabled = true;
  const value = pin.value.trim();
  pin.value = '';
  let result = null;
  try { result = await window.lockAPI.tryPin(value); } catch (_) {}
  unlock.disabled = false;
  if (result && result.ok) return; // the main process removes this screen
  if (result && result.retryAfterMs > 0) {
    startWait(result.retryAfterMs);
  } else {
    message.textContent = 'Wrong PIN.';
    pin.focus();
  }
});

window.addEventListener('focus', () => { if (hasPin && !pin.disabled) pin.focus(); });
forgot.addEventListener('click', () => window.lockAPI.forgotPin());
init();
