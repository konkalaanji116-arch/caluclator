(() => {
  'use strict';

  // ---------------- DOM References ----------------
  const authView = document.getElementById('auth-view');
  const calcView = document.getElementById('calc-view');

  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  const authForm = document.getElementById('auth-form');
  const authSubtitle = document.getElementById('auth-subtitle');
  const authNameInput = document.getElementById('auth-name');
  const authPasswordInput = document.getElementById('auth-password');
  const authMessage = document.getElementById('auth-message');
  const authSubmitBtn = document.getElementById('auth-submit');
  const authFooterNote = document.getElementById('auth-footer-note');
  const dbStatusEl = document.getElementById('db-status');
  const dbStatusText = document.getElementById('db-status-text');

  const savedAccountsBox = document.getElementById('saved-accounts');
  const savedChipsEl = document.getElementById('saved-chips');
  const loginHelper = document.getElementById('login-helper');
  const forgotBtn = document.getElementById('forgot-btn');
  const resetConfirm = document.getElementById('reset-confirm');
  const resetNameLabel = document.getElementById('reset-name-label');
  const resetCancelBtn = document.getElementById('reset-cancel-btn');
  const resetYesBtn = document.getElementById('reset-yes-btn');

  const userDisplayName = document.getElementById('user-display-name');
  const historyBtn = document.getElementById('history-btn');
  const historyPanel = document.getElementById('history-panel');
  const historyListEl = document.getElementById('history-list');
  const historyEmptyEl = document.getElementById('history-empty');
  const clearHistoryBtn = document.getElementById('clear-history-btn');
  const soundBtn = document.getElementById('sound-btn');
  const logoutBtn = document.getElementById('logout-btn');

  const exprEl = document.getElementById('calc-expression');
  const resultEl = document.getElementById('calc-result');
  const keypadEl = document.querySelector('.keypad');
  const opButtons = Array.from(document.querySelectorAll('.key-orb[data-op]'));

  // ---------------- App State ----------------
  let authMode = 'signup'; // 'signup' | 'login'
  let currentUser = null;
  let savedProfiles = [];
  let pendingResetName = null;
  let backendOnline = false;
  let historyItems = [];

  // ---------------- API Client ----------------
  async function apiRequest(url, options = {}) {
    const config = {
      credentials: 'same-origin',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      ...options,
    };

    const res = await fetch(url, config);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function setDbStatus(state, text) {
    dbStatusEl.classList.remove('online', 'offline');
    if (state === 'online') {
      dbStatusEl.classList.add('online');
      backendOnline = true;
    } else if (state === 'offline') {
      dbStatusEl.classList.add('offline');
      backendOnline = false;
    }
    dbStatusText.textContent = text;
  }

  // ---------------- Droplet Sound Engine (Web Audio API) ----------------
  let soundEnabled = true;
  let audioCtx = null;

  const DIGIT_FREQ = {
    '0': 293.66,
    '1': 329.63,
    '2': 392.00,
    '3': 440.00,
    '4': 493.88,
    '5': 523.25,
    '6': 587.33,
    '7': 659.25,
    '8': 783.99,
    '9': 880.00,
  };

  function playDropletTone(kind = 'digit', detail = '') {
    if (!soundEnabled) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    try {
      if (!audioCtx) audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = kind === 'op' ? 'triangle' : 'sine';

      let startFreq = 480;
      let endFreq = 620;
      let dur = 0.085;
      let peak = 0.065;

      if (kind === 'digit') {
        startFreq = DIGIT_FREQ[detail] || 440;
        endFreq = startFreq * 1.18;
      } else if (kind === 'op') {
        startFreq = 350;
        endFreq = 260;
        dur = 0.095;
        peak = 0.055;
      } else if (kind === 'equals') {
        startFreq = 523.25;
        endFreq = 783.99;
        dur = 0.14;
        peak = 0.075;
      } else if (kind === 'util') {
        startFreq = 390;
        endFreq = 210;
        dur = 0.08;
        peak = 0.05;
      }

      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.01);
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  soundBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    soundBtn.classList.toggle('muted', !soundEnabled);
    soundBtn.setAttribute('aria-pressed', String(soundEnabled));
    soundBtn.setAttribute('aria-label', soundEnabled ? 'Mute droplet sounds' : 'Unmute droplet sounds');
    soundBtn.title = soundEnabled ? 'Droplet key sounds: On' : 'Droplet key sounds: Off';
    if (soundEnabled) playDropletTone('equals');
  });

  // ---------------- UI Helpers ----------------
  function normalizeName(name) {
    return String(name || '').trim().toLowerCase();
  }

  function escapeHtml(text) {
    return String(text)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function showAuthMessage(text, type = '', action = null) {
    authMessage.className = 'auth-message' + (type ? ` ${type}` : '');
    if (!text) {
      authMessage.textContent = '';
      return;
    }
    authMessage.textContent = text;
    if (action) {
      authMessage.appendChild(document.createTextNode(' '));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'inline-action';
      btn.textContent = action.label;
      btn.addEventListener('click', action.onClick);
      authMessage.appendChild(btn);
    }
  }

  function triggerShake(el) {
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
  }

  // ---------------- Auth View Logic ----------------
  async function refreshProfiles() {
    try {
      const { ok, data } = await apiRequest('/api/profiles');
      if (ok && Array.isArray(data.profiles)) {
        savedProfiles = data.profiles;
      }
    } catch {
      savedProfiles = [];
    }
    renderSavedAccounts();
    updateAuthHelperVisibility();
  }

  function updateAuthHelperVisibility() {
    const isSignup = authMode === 'signup';
    const userCount = savedProfiles.length;
    loginHelper.classList.toggle('hidden', isSignup || userCount === 0);
    authFooterNote.textContent = isSignup
      ? 'Saved in SQLite database so you can log in next time with your name & password.'
      : userCount > 0
        ? 'Tap your name above or type it to log in quickly.'
        : 'No account saved yet — create one with just your name & password.';
  }

  function renderSavedAccounts() {
    savedChipsEl.innerHTML = '';
    if (authMode !== 'login' || savedProfiles.length === 0) {
      savedAccountsBox.classList.add('hidden');
      return;
    }

    const currentNormalized = normalizeName(authNameInput.value);
    savedProfiles.forEach((profile) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isSelected = currentNormalized === normalizeName(profile.displayName);
      chip.className = 'profile-chip' + (isSelected ? ' selected' : '');
      const initial = (profile.displayName || '?').trim().charAt(0).toUpperCase();
      chip.innerHTML = `<span class="chip-dot" aria-hidden="true">${escapeHtml(initial)}</span><span>${escapeHtml(profile.displayName)}</span>`;
      chip.addEventListener('click', () => {
        authNameInput.value = profile.displayName;
        renderSavedAccounts();
        resetConfirm.classList.add('hidden');
        showAuthMessage(`Ready! Enter the password for ${profile.displayName}.`, 'success');
        authPasswordInput.focus();
      });
      savedChipsEl.appendChild(chip);
    });

    savedAccountsBox.classList.remove('hidden');
  }

  function setAuthMode(mode, { preserveMessage = false } = {}) {
    authMode = mode;
    const isSignup = mode === 'signup';

    tabSignup.classList.toggle('active', isSignup);
    tabSignup.setAttribute('aria-selected', String(isSignup));
    tabLogin.classList.toggle('active', !isSignup);
    tabLogin.setAttribute('aria-selected', String(!isSignup));

    authPasswordInput.setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
    authPasswordInput.placeholder = isSignup ? 'Set your password (min 4 chars)' : 'Enter your password';
    authSubmitBtn.textContent = isSignup ? 'Create & Enter' : 'Log In';
    authSubtitle.textContent = isSignup
      ? 'Choose your own name & password'
      : 'Welcome back! Enter your saved details';

    resetConfirm.classList.add('hidden');
    pendingResetName = null;
    updateAuthHelperVisibility();
    renderSavedAccounts();

    if (!preserveMessage) {
      showAuthMessage('');
    }
  }

  function openCalculator(user) {
    currentUser = user;
    userDisplayName.textContent = user.displayName;
    resetCalculator();
    closeHistoryPanel();
    authView.classList.add('hidden');
    calcView.classList.remove('hidden');
    authForm.reset();
    showAuthMessage('');
    loadHistory();
  }

  async function openAuth(defaultMode) {
    currentUser = null;
    historyItems = [];
    closeHistoryPanel();
    calcView.classList.add('hidden');
    authView.classList.remove('hidden');

    document.querySelectorAll('.eye-btn.showing').forEach((btn) => {
      const target = document.getElementById(btn.dataset.togglePassword);
      if (target) target.type = 'password';
      btn.classList.remove('showing');
      btn.setAttribute('aria-label', 'Show password');
      btn.title = 'Show password';
    });

    await refreshProfiles();
    setAuthMode(defaultMode);

    if (defaultMode === 'login' && savedProfiles.length === 1) {
      authNameInput.value = savedProfiles[0].displayName;
      renderSavedAccounts();
      authPasswordInput.focus();
    } else {
      authNameInput.focus();
    }
  }

  authNameInput.addEventListener('input', () => {
    if (authMode === 'login') renderSavedAccounts();
  });

  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      btn.classList.toggle('showing', reveal);
      const label = reveal ? 'Hide password' : 'Show password';
      btn.setAttribute('aria-label', label);
      btn.title = label;
    });
  });

  tabLogin.addEventListener('click', () => {
    setAuthMode('login');
    authNameInput.focus();
  });

  tabSignup.addEventListener('click', () => {
    setAuthMode('signup');
    authNameInput.focus();
  });

  // Forgot password inline helper
  forgotBtn.addEventListener('click', () => {
    if (savedProfiles.length === 0) return;
    const typedKey = normalizeName(authNameInput.value);
    const match = savedProfiles.find((p) => normalizeName(p.displayName) === typedKey) || savedProfiles[0];
    pendingResetName = match.displayName;
    resetNameLabel.textContent = match.displayName;
    resetConfirm.classList.remove('hidden');
  });

  resetCancelBtn.addEventListener('click', () => {
    resetConfirm.classList.add('hidden');
    pendingResetName = null;
  });

  resetYesBtn.addEventListener('click', async () => {
    if (!pendingResetName) return;
    resetYesBtn.disabled = true;
    try {
      const { ok, data } = await apiRequest('/api/auth/reset', {
        method: 'POST',
        body: JSON.stringify({ name: pendingResetName }),
      });
      if (!ok) {
        showAuthMessage(data.error || 'Could not reset account.', 'error');
        return;
      }
      const removedName = data.resetName || pendingResetName;
      resetConfirm.classList.add('hidden');
      pendingResetName = null;
      await refreshProfiles();
      authNameInput.value = removedName;
      authPasswordInput.value = '';
      setAuthMode('signup', { preserveMessage: true });
      showAuthMessage(`Reset complete! Set a new password for ${removedName}.`, 'success');
      authPasswordInput.focus();
    } catch {
      showAuthMessage('Cannot reach server. Make sure "node server.js" is running.', 'error');
    } finally {
      resetYesBtn.disabled = false;
    }
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const rawName = authNameInput.value.trim();
    const password = authPasswordInput.value;

    if (!backendOnline && window.location.protocol === 'file:') {
      showAuthMessage('Start the backend with "node server.js" and open http://localhost:3000.', 'error');
      triggerShake(authView);
      return;
    }

    if (!rawName) {
      showAuthMessage('Please enter your name.', 'error');
      triggerShake(authView);
      authNameInput.focus();
      return;
    }

    if (password.length < 4) {
      showAuthMessage('Password must be at least 4 characters.', 'error');
      triggerShake(authView);
      authPasswordInput.focus();
      return;
    }

    authSubmitBtn.disabled = true;
    const endpoint = authMode === 'signup' ? '/api/auth/register' : '/api/auth/login';

    try {
      const { ok, data } = await apiRequest(endpoint, {
        method: 'POST',
        body: JSON.stringify({ name: rawName, password }),
      });

      if (!ok) {
        if (data.code === 'NAME_EXISTS') {
          showAuthMessage('That name is already saved.', 'error', {
            label: 'Log in instead',
            onClick: () => {
              setAuthMode('login', { preserveMessage: true });
              showAuthMessage(`Enter the password for ${data.displayName || rawName}.`, 'success');
              authPasswordInput.focus();
            },
          });
        } else if (data.code === 'USER_NOT_FOUND') {
          showAuthMessage('No account found with that name.', 'error', {
            label: 'Create it now',
            onClick: () => {
              setAuthMode('signup', { preserveMessage: true });
              showAuthMessage('Ready! Click "Create & Enter" to save this login.', 'success');
            },
          });
        } else {
          showAuthMessage(data.error || 'Could not sign in. Please try again.', 'error');
        }
        triggerShake(authView);
        if (data.code === 'INVALID_PASSWORD') authPasswordInput.select();
        return;
      }

      setDbStatus('online', 'Connected to SQLite database');
      openCalculator(data.user);
    } catch {
      setDbStatus('offline', 'Server offline — run node server.js');
      showAuthMessage('Could not connect to the backend server.', 'error');
      triggerShake(authView);
    } finally {
      authSubmitBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Proceed to login view even if server was restarted
    }
    openAuth('login');
  });

  // ---------------- Saved History Drawer (SQLite) ----------------
  function closeHistoryPanel() {
    historyPanel.classList.add('hidden');
    historyBtn.classList.remove('active');
    historyBtn.setAttribute('aria-expanded', 'false');
  }

  function renderHistory() {
    historyListEl.innerHTML = '';
    const hasItems = historyItems.length > 0;
    historyEmptyEl.classList.toggle('hidden', hasItems);
    clearHistoryBtn.classList.toggle('hidden', !hasItems);

    historyItems.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'history-item';

      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'history-item-btn';
      loadBtn.title = 'Load result into display';
      loadBtn.innerHTML = `<span class="history-expr">${escapeHtml(item.expression)} =</span><span class="history-res">${escapeHtml(item.result)}</span>`;
      loadBtn.addEventListener('click', () => {
        const numeric = item.result.replaceAll(',', '');
        state.current = numeric;
        state.previous = parseFloat(numeric);
        state.operator = null;
        state.expression = `${item.expression} =`;
        state.waitingForNext = true;
        state.justEvaluated = true;
        state.hasError = false;
        renderCalculator();
        playDropletTone('digit', '5');
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'history-del';
      delBtn.setAttribute('aria-label', 'Delete history entry');
      delBtn.title = 'Remove';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => deleteHistoryItem(item.id));

      li.appendChild(loadBtn);
      li.appendChild(delBtn);
      historyListEl.appendChild(li);
    });
  }

  async function loadHistory() {
    try {
      const { ok, status, data } = await apiRequest('/api/calculations');
      if (status === 401) {
        openAuth('login');
        return;
      }
      if (ok && Array.isArray(data.calculations)) {
        historyItems = data.calculations;
        renderHistory();
      }
    } catch {
      // Keep UI usable even if transient network error occurs
    }
  }

  async function saveCalculationToDb(expression, result) {
    if (!currentUser) return;
    try {
      const { ok, data } = await apiRequest('/api/calculations', {
        method: 'POST',
        body: JSON.stringify({ expression, result }),
      });
      if (ok && data.calculation) {
        historyItems.unshift(data.calculation);
        if (historyItems.length > 30) historyItems.pop();
        renderHistory();
      }
    } catch {
      // Don't block calculator UI
    }
  }

  async function deleteHistoryItem(id) {
    try {
      const { ok } = await apiRequest(`/api/calculations/${id}`, { method: 'DELETE' });
      if (ok) {
        historyItems = historyItems.filter((item) => item.id !== id);
        renderHistory();
      }
    } catch {
      // ignore
    }
  }

  clearHistoryBtn.addEventListener('click', async () => {
    try {
      const { ok } = await apiRequest('/api/calculations', { method: 'DELETE' });
      if (ok) {
        historyItems = [];
        renderHistory();
      }
    } catch {
      // ignore
    }
  });

  historyBtn.addEventListener('click', () => {
    const opening = historyPanel.classList.contains('hidden');
    historyPanel.classList.toggle('hidden', !opening);
    historyBtn.classList.toggle('active', opening);
    historyBtn.setAttribute('aria-expanded', String(opening));
    if (opening) {
      loadHistory();
      playDropletTone('util');
    }
  });

  // ---------------- Interactive Glass Sheen & Ripple FX ----------------
  keypadEl.addEventListener('pointermove', (event) => {
    const btn = event.target.closest('button.key');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    btn.style.setProperty('--mx', `${x}%`);
    btn.style.setProperty('--my', `${y}%`);
  });

  function spawnRipple(btn, clientX, clientY) {
    if (!btn || !btn.getBoundingClientRect) return;
    const rect = btn.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    const size = Math.max(rect.width, rect.height);
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    const rx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const ry = clientY !== undefined ? clientY - rect.top : rect.height / 2;
    ripple.style.left = `${rx}px`;
    ripple.style.top = `${ry}px`;
    btn.appendChild(ripple);
    window.setTimeout(() => ripple.remove(), 540);
  }

  // ---------------- Calculator Logic (Basic Ops Only) ----------------
  const OP_SYMBOL = {
    '+': '+',
    '-': '−',
    '*': '×',
    '/': '÷',
  };

  let state = {
    current: '0',
    previous: null,
    operator: null,
    expression: '',
    waitingForNext: false,
    justEvaluated: false,
    hasError: false,
  };

  function resetCalculator() {
    state = {
      current: '0',
      previous: null,
      operator: null,
      expression: '',
      waitingForNext: false,
      justEvaluated: false,
      hasError: false,
    };
    renderCalculator();
  }

  function cleanNumber(num) {
    if (!Number.isFinite(num)) return null;
    if (Math.abs(num) === 0) return 0;
    return Number(num.toPrecision(12));
  }

  function formatNumber(num) {
    const cleaned = cleanNumber(num);
    if (cleaned === null) return "Can't ÷ 0";
    if (Math.abs(cleaned) >= 1e12 || (Math.abs(cleaned) > 0 && Math.abs(cleaned) < 1e-8)) {
      return cleaned.toExponential(6).replace(/\.?0+e/, 'e');
    }
    return String(cleaned);
  }

  function formatDisplayValue(str) {
    if (state.hasError) return str;
    if (str.includes('e') || str.includes('E')) return str;
    const isNeg = str.startsWith('-');
    const unsigned = isNeg ? str.slice(1) : str;
    const [intPart, decPart] = unsigned.split('.');
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const signed = isNeg ? `-${grouped}` : grouped;
    return decPart !== undefined ? `${signed}.${decPart}` : signed;
  }

  function compute(a, b, op) {
    switch (op) {
      case '+': return cleanNumber(a + b);
      case '-': return cleanNumber(a - b);
      case '*': return cleanNumber(a * b);
      case '/':
        if (b === 0) return null;
        return cleanNumber(a / b);
      default:
        return b;
    }
  }

  function renderCalculator() {
    const displayText = formatDisplayValue(state.current);
    resultEl.textContent = displayText;
    exprEl.innerHTML = state.expression ? escapeHtml(state.expression) : '&nbsp;';

    resultEl.classList.toggle('is-error', state.hasError);
    resultEl.classList.remove('compact', 'tiny');
    if (!state.hasError) {
      if (displayText.length > 14) {
        resultEl.classList.add('tiny');
      } else if (displayText.length > 10) {
        resultEl.classList.add('compact');
      }
    }

    const highlightOp = state.waitingForNext && !state.justEvaluated ? state.operator : null;
    opButtons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.op === highlightOp);
    });
  }

  function setError(message = "Can't ÷ 0") {
    state.current = message;
    state.previous = null;
    state.operator = null;
    state.waitingForNext = true;
    state.justEvaluated = true;
    state.hasError = true;
    renderCalculator();
  }

  function inputDigit(digit) {
    if (state.hasError) resetCalculator();

    if (state.waitingForNext || state.justEvaluated) {
      state.current = digit;
      state.waitingForNext = false;
      if (state.justEvaluated) {
        state.expression = '';
        state.previous = null;
        state.operator = null;
        state.justEvaluated = false;
      }
    } else if (state.current === '0') {
      state.current = digit;
    } else {
      const digitCount = state.current.replace(/[^0-9]/g, '').length;
      if (digitCount >= 12) return;
      state.current += digit;
    }
    renderCalculator();
  }

  function inputDecimal() {
    if (state.hasError) resetCalculator();

    if (state.waitingForNext || state.justEvaluated) {
      state.current = '0.';
      state.waitingForNext = false;
      if (state.justEvaluated) {
        state.expression = '';
        state.previous = null;
        state.operator = null;
        state.justEvaluated = false;
      }
    } else if (!state.current.includes('.')) {
      state.current += '.';
    }
    renderCalculator();
  }

  function inputBackspace() {
    if (state.hasError || state.justEvaluated) {
      resetCalculator();
      return;
    }
    if (state.waitingForNext) return;

    if (state.current.length <= 1 || (state.current.length === 2 && state.current.startsWith('-'))) {
      state.current = '0';
    } else {
      state.current = state.current.slice(0, -1);
    }
    renderCalculator();
  }

  function inputOperator(op) {
    if (state.hasError) return;

    const currentVal = parseFloat(state.current);

    if (state.operator && !state.waitingForNext) {
      const out = compute(state.previous, currentVal, state.operator);
      if (out === null) {
        state.expression = `${formatDisplayValue(String(state.previous))} ${OP_SYMBOL[state.operator]} ${formatDisplayValue(state.current)} =`;
        setError();
        return;
      }
      state.previous = out;
      state.current = formatNumber(out);
    } else {
      state.previous = currentVal;
    }

    state.operator = op;
    state.waitingForNext = true;
    state.justEvaluated = false;
    state.expression = `${formatDisplayValue(formatNumber(state.previous))} ${OP_SYMBOL[op]}`;
    renderCalculator();
  }

  function inputPercent() {
    if (state.hasError) return;

    const currentVal = parseFloat(state.current);
    if (Number.isNaN(currentVal)) return;

    let pctValue;
    if (state.previous !== null && (state.operator === '+' || state.operator === '-')) {
      pctValue = cleanNumber((state.previous * currentVal) / 100);
    } else {
      pctValue = cleanNumber(currentVal / 100);
    }

    if (pctValue === null) {
      setError('Error');
      return;
    }

    const exprText = `${formatDisplayValue(String(currentVal))}%`;
    state.current = formatNumber(pctValue);
    if (!state.operator || state.justEvaluated) {
      state.expression = exprText;
      state.previous = null;
      state.operator = null;
      state.waitingForNext = true;
      state.justEvaluated = true;
      renderCalculator();
      saveCalculationToDb(exprText, formatDisplayValue(state.current));
    } else {
      state.waitingForNext = false;
      state.expression = `${formatDisplayValue(formatNumber(state.previous))} ${OP_SYMBOL[state.operator]} ${exprText}`;
      renderCalculator();
    }
  }

  function inputEquals() {
    if (state.hasError) {
      resetCalculator();
      return;
    }
    if (state.operator === null || state.previous === null) return;

    const rhs = parseFloat(state.current);
    const out = compute(state.previous, rhs, state.operator);
    const lhsText = formatDisplayValue(formatNumber(state.previous));
    const rhsText = formatDisplayValue(formatNumber(rhs));
    const exprNoEq = `${lhsText} ${OP_SYMBOL[state.operator]} ${rhsText}`;
    state.expression = `${exprNoEq} =`;

    if (out === null) {
      setError();
      return;
    }

    state.current = formatNumber(out);
    state.previous = out;
    state.operator = null;
    state.waitingForNext = true;
    state.justEvaluated = true;
    renderCalculator();
    saveCalculationToDb(exprNoEq, formatDisplayValue(state.current));
  }

  function handleKeypadClick(event) {
    const btn = event.target.closest('button.key');
    if (!btn) return;

    spawnRipple(btn, event.clientX, event.clientY);

    if (btn.dataset.digit !== undefined) {
      playDropletTone('digit', btn.dataset.digit);
      inputDigit(btn.dataset.digit);
    } else if (btn.dataset.op) {
      playDropletTone('op');
      inputOperator(btn.dataset.op);
    } else if (btn.dataset.action === 'decimal') {
      playDropletTone('digit', '5');
      inputDecimal();
    } else if (btn.dataset.action === 'percent') {
      playDropletTone('op');
      inputPercent();
    } else if (btn.dataset.action === 'clear') {
      playDropletTone('util');
      resetCalculator();
    } else if (btn.dataset.action === 'backspace') {
      playDropletTone('util');
      inputBackspace();
    } else if (btn.dataset.action === 'equals') {
      playDropletTone('equals');
      inputEquals();
    }
  }

  keypadEl.addEventListener('click', handleKeypadClick);

  function flashButton(selector) {
    const btn = keypadEl.querySelector(selector);
    if (!btn) return;
    btn.classList.add('pressed');
    spawnRipple(btn);
    window.setTimeout(() => btn.classList.remove('pressed'), 120);
  }

  window.addEventListener('keydown', (event) => {
    if (!currentUser || calcView.classList.contains('hidden')) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const { key } = event;
    if (/^[0-9]$/.test(key)) {
      playDropletTone('digit', key);
      inputDigit(key);
      flashButton(`[data-digit="${key}"]`);
    } else if (key === '.') {
      playDropletTone('digit', '5');
      inputDecimal();
      flashButton('[data-action="decimal"]');
    } else if (key === '+' || key === '-' || key === '*' || key === '/') {
      event.preventDefault();
      playDropletTone('op');
      inputOperator(key);
      flashButton(`[data-op="${key}"]`);
    } else if (key === '%') {
      playDropletTone('op');
      inputPercent();
      flashButton('[data-action="percent"]');
    } else if (key === 'Enter' || key === '=') {
      event.preventDefault();
      playDropletTone('equals');
      inputEquals();
      flashButton('[data-action="equals"]');
    } else if (key === 'Backspace') {
      playDropletTone('util');
      inputBackspace();
      flashButton('[data-action="backspace"]');
    } else if (key === 'Escape' || key === 'Delete') {
      playDropletTone('util');
      resetCalculator();
      flashButton('[data-action="clear"]');
    }
  });

  // ---------------- Boot ----------------
  async function init() {
    if (window.location.protocol === 'file:') {
      setDbStatus('offline', 'Run "node server.js" & visit localhost:3000');
      setAuthMode('signup');
      return;
    }

    try {
      const health = await apiRequest('/api/health');
      if (!health.ok) throw new Error('Health check failed');
      setDbStatus('online', 'Connected to SQLite database');
    } catch {
      setDbStatus('offline', 'Server offline — run node server.js');
      setAuthMode('signup');
      return;
    }

    // Resume active session cookie if still valid in SQLite
    try {
      const me = await apiRequest('/api/auth/me');
      if (me.ok && me.data.user) {
        openCalculator(me.data.user);
        return;
      }
    } catch {
      // Fall through to auth view
    }

    await refreshProfiles();
    const initialMode = savedProfiles.length > 0 ? 'login' : 'signup';
    setAuthMode(initialMode);
    if (initialMode === 'login' && savedProfiles.length === 1) {
      authNameInput.value = savedProfiles[0].displayName;
      renderSavedAccounts();
      authPasswordInput.focus();
    } else {
      authNameInput.focus();
    }
  }

  init();
})();
