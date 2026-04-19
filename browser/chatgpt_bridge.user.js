// ==UserScript==
// @name         WordGPT
// @namespace    http://tampermonkey.net/
// @version      2.9.0
// @description  WordGPT bridge for ChatGPT with resilient local sync
// @match        https://chatgpt.com/*
// @connect      localhost
// @connect      127.0.0.1
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_info
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const ENDPOINT = 'http://localhost:3000/zoterogpt';
  const LOCK_KEY = 'word_chatgpt_bridge_pro_lock';
  const SHOW_PROMPT_KEY = 'word_bridge_show_connect_prompt';
  const TAB_ID = Math.random().toString(36).slice(2);
  const SESSION_SECRET = Math.random().toString(36).slice(2);
  const LOCK_STALE_MS = 30000;
  const HEARTBEAT_MS = 5000;
  const SCRIPT_VERSION = GM_info?.script?.version || '2.9.0';

  const state = {
    isConnected: false,
    isRunning: false,
    isConnecting: false,
    polling: false,
    reconnectTimer: null,
    currentTaskId: null,
    baselineAssistantCount: 0,
    baselineTurnCount: 0,
    capturedText: '',
    lastTextChangeAt: 0,
    taskStartedAt: 0,
    observer: null,
    observeTimer: null,
    heartbeatTimer: null,
    lastPushedText: '',
    streamEndedAt: 0,
    lastObservedText: '',
    stableObservationCount: 0,
  };

  const log = {
    info: (...args) => console.log('[WordGPTBridge]', ...args),
    warn: (...args) => console.warn('[WordGPTBridge]', ...args),
    err: (...args) => console.error('[WordGPTBridge]', ...args),
  };

  function request(payload, timeout = 20000) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: ENDPOINT,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(payload),
        timeout,
        onload: (response) => {
          try {
            resolve(JSON.parse(response.responseText || '{}'));
          } catch (error) {
            reject(error);
          }
        },
        onerror: reject,
        ontimeout: () => {
          if (payload.action === 'poll' || payload.action === 'heartbeat') resolve({});
          else reject(new Error('timeout'));
        },
      });
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function gmGetJson(key, fallback) {
    try {
      return JSON.parse(GM_getValue(key, JSON.stringify(fallback)));
    } catch {
      return fallback;
    }
  }

  function gmSetJson(key, value) {
    GM_setValue(key, JSON.stringify(value));
  }

  function lockPayload() {
    return { isLocked: true, tabId: TAB_ID, updatedAt: Date.now() };
  }

  function hasLock() {
    const current = gmGetJson(LOCK_KEY, { isLocked: false, tabId: null, updatedAt: 0 });
    if (!current.isLocked) return false;
    if (current.tabId === TAB_ID) return true;
    return Date.now() - (current.updatedAt || 0) > LOCK_STALE_MS;
  }

  function acquireLock(force = false) {
    const current = gmGetJson(LOCK_KEY, { isLocked: false, tabId: null, updatedAt: 0 });
    const stale = current.isLocked && (Date.now() - (current.updatedAt || 0) > LOCK_STALE_MS);
    if (force || !current.isLocked || current.tabId === TAB_ID || stale) {
      gmSetJson(LOCK_KEY, lockPayload());
      return true;
    }
    return false;
  }

  function refreshLock() {
    const current = gmGetJson(LOCK_KEY, { isLocked: false, tabId: null, updatedAt: 0 });
    if (current.tabId === TAB_ID) gmSetJson(LOCK_KEY, lockPayload());
  }

  function releaseLock() {
    const current = gmGetJson(LOCK_KEY, { isLocked: false, tabId: null, updatedAt: 0 });
    if (current.tabId === TAB_ID) {
      gmSetJson(LOCK_KEY, { isLocked: false, tabId: null, updatedAt: Date.now() });
    }
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function getCurrentConversationId() {
    const match = location.pathname.match(/\/c\/([a-z0-9-]+)/i);
    return match ? match[1] : '';
  }

  function bridgeSnapshot() {
    return {
      url: location.href,
      icon: document.querySelector('link[rel*=icon]')?.href || '',
      version: SCRIPT_VERSION,
      currentConversationId: getCurrentConversationId(),
    };
  }

  function ensureStyles() {
    if (document.getElementById('word-bridge-style')) return;
    const style = document.createElement('style');
    style.id = 'word-bridge-style';
    style.textContent = `
      .word-bridge-toast{position:fixed;top:12px;right:12px;z-index:999999;opacity:0;transform:translateY(-4px);transition:.16s ease}
      .word-bridge-toast.show{opacity:1;transform:none}
      .word-bridge-toast-box{padding:7px 9px;border-radius:10px;background:#fffaf3;color:#243037;border:1px solid #d7c9b1;box-shadow:0 10px 26px rgba(52,37,14,.16);font:12px/1.35 system-ui}
      .word-bridge-connect-box{position:fixed;top:12px;right:12px;z-index:999998;width:min(252px,calc(100vw - 20px));background:#fffaf3;color:#243037;border:1px solid #d7c9b1;border-radius:12px;box-shadow:0 16px 36px rgba(52,37,14,.2);padding:10px}
      .word-bridge-connect-title{font-weight:700;font-size:12px;margin-bottom:4px}
      .word-bridge-connect-desc{font-size:11px;line-height:1.4;color:#5f6b73;margin-bottom:8px}
      .word-bridge-connect-actions{display:flex;justify-content:flex-end;gap:6px}
      .word-bridge-btn{border:none;border-radius:9px;padding:6px 9px;cursor:pointer;font:11px/1.2 system-ui}
      .word-bridge-btn.ghost{background:#f5ecdf;color:#243037;border:1px solid #ddceb4}
      .word-bridge-btn.primary{background:#167f74;color:#fff}
      .word-bridge-btn.primary:hover{background:#11675d}
    `;
    document.documentElement.appendChild(style);
  }

  function toast(text) {
    if (!document.body) return;
    const wrap = document.createElement('div');
    wrap.className = 'word-bridge-toast';
    wrap.innerHTML = `<div class="word-bridge-toast-box">${escapeHtml(text)}</div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    setTimeout(() => wrap.remove(), 1800);
  }

  function clearReconnectTimer() {
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  function scheduleReconnect(delay = 1000) {
    if (state.reconnectTimer || !state.isRunning || !hasLock()) return;
    state.reconnectTimer = setTimeout(async () => {
      state.reconnectTimer = null;
      if (!state.isRunning || state.isConnected || !hasLock()) return;
      await handshake({ silent: true, startPolling: !state.polling });
    }, delay);
  }

  async function sendHeartbeat() {
    refreshLock();
    if (!state.isConnected || !state.isRunning || !hasLock()) return;
    const response = await request({ action: 'heartbeat', sessionSecret: SESSION_SECRET, ...bridgeSnapshot() }, 3000).catch(() => ({}));
    if (response?.error === 'SESSION_EXPIRED') {
      state.isConnected = false;
      stopHeartbeat();
      scheduleReconnect(500);
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    state.heartbeatTimer = setInterval(() => {
      sendHeartbeat().catch(() => {});
    }, HEARTBEAT_MS);
  }

  function stopHeartbeat() {
    if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }

  function setupCrossTabListener() {
    GM_addValueChangeListener(LOCK_KEY, (_, __, nextValue, remote) => {
      if (!remote) return;
      try {
        const current = JSON.parse(nextValue);
        if (current.isLocked && current.tabId !== TAB_ID && state.isRunning) {
          state.isRunning = false;
          state.isConnected = false;
          state.polling = false;
          clearReconnectTimer();
          stopHeartbeat();
          stopCapture();
          log.warn('bridge lock moved to another tab');
        }
      } catch {}
    });
  }

  function registerMenu() {
    GM_registerMenuCommand('连接 Word 桥接', async () => {
      state.isRunning = true;
      acquireLock(true);
      await handshake({ silent: false, startPolling: true });
    });

    GM_registerMenuCommand('断开 Word 桥接', async () => {
      await disconnect();
      toast('Word 桥接已断开');
    });

    const showPrompt = GM_getValue(SHOW_PROMPT_KEY, true);
    GM_registerMenuCommand(showPrompt ? '关闭连接提示' : '开启连接提示', () => {
      GM_setValue(SHOW_PROMPT_KEY, !showPrompt);
      toast(`连接提示已${showPrompt ? '关闭' : '开启'}`);
    });
  }

  function showConnectPrompt() {
    return new Promise((resolve) => {
      ensureStyles();
      let seconds = 3;
      const box = document.createElement('div');
      box.className = 'word-bridge-connect-box';
      box.innerHTML = `
        <div class="word-bridge-connect-title">连接 Word 桥接 v${escapeHtml(SCRIPT_VERSION)}</div>
        <div class="word-bridge-connect-desc">检测到 ChatGPT 页面。是否连接本地桥接服务？<br />3 秒后自动连接。</div>
        <div class="word-bridge-connect-actions">
          <button class="word-bridge-btn ghost" data-action="deny">取消</button>
          <button class="word-bridge-btn primary" data-action="ok">连接 <span data-countdown>3</span></button>
        </div>
      `;
      document.body.appendChild(box);

      const countdownEl = box.querySelector('[data-countdown]');
      const timer = setInterval(() => {
        seconds -= 1;
        if (countdownEl) countdownEl.textContent = String(seconds);
        if (seconds <= 0) cleanup(true);
      }, 1000);

      function cleanup(result) {
        clearInterval(timer);
        box.remove();
        resolve(result);
      }

      box.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action]');
        if (!button) return;
        cleanup(button.dataset.action === 'ok');
      });
    });
  }

  async function maybePromptThenConnect() {
    if (!acquireLock()) return;
    const shouldShowPrompt = GM_getValue(SHOW_PROMPT_KEY, true);
    const shouldConnect = shouldShowPrompt ? await showConnectPrompt() : true;
    if (!shouldConnect) {
      releaseLock();
      toast('已取消连接');
      return;
    }
    state.isRunning = true;
    await handshake({ silent: false, startPolling: true });
  }

  async function handshake({ silent = false, startPolling = true } = {}) {
    if (state.isConnecting) return false;
    state.isConnecting = true;
    try {
      const response = await request({
        action: 'connect',
        ai: 'ChatGPT',
        sessionSecret: SESSION_SECRET,
        ...bridgeSnapshot(),
      }, 8000);

      if (response.status === 'connected') {
        state.isConnected = true;
        state.isRunning = true;
        refreshLock();
        clearReconnectTimer();
        startHeartbeat();
        sendHeartbeat().catch(() => {});
        log.info(`connected v${SCRIPT_VERSION}`, bridgeSnapshot().currentConversationId || '(new chat)');
        if (!silent) toast(`Word 桥接已连接 v${SCRIPT_VERSION}`);
        if (startPolling && !state.polling) startPollingLoop().catch((error) => log.err('poll loop failed', error));
        return true;
      }
    } catch (error) {
      log.err('connect failed', error);
      if (!silent) toast('Word 桥接连接失败');
    } finally {
      state.isConnecting = false;
    }

    state.isConnected = false;
    stopHeartbeat();
    scheduleReconnect(1500);
    return false;
  }

  async function disconnect() {
    stopCapture();
    clearReconnectTimer();
    stopHeartbeat();
    state.polling = false;
    state.isRunning = false;
    state.isConnected = false;
    releaseLock();
    await request({ action: 'disconnect', sessionSecret: SESSION_SECRET, ...bridgeSnapshot() }, 4000).catch(() => {});
  }

  async function startPollingLoop() {
    if (state.polling) return;
    state.polling = true;

    while (state.isRunning && hasLock()) {
      try {
        if (!state.isConnected) {
          await handshake({ silent: true, startPolling: false });
          await sleep(700);
          continue;
        }

        if (state.currentTaskId) {
          refreshLock();
          await sleep(500);
          continue;
        }

        refreshLock();
        const response = await request({ action: 'poll', sessionSecret: SESSION_SECRET, ...bridgeSnapshot() }, 30000);
        if (response?.error === 'SESSION_EXPIRED') {
          log.warn('session expired');
          state.isConnected = false;
          stopHeartbeat();
          scheduleReconnect(500);
          await sleep(800);
          continue;
        }

        if (response.control) {
          await runControl(response.control);
        } else if (response.task) {
          await runTask(response.task);
        }
      } catch (error) {
        log.warn('poll failed', error);
        scheduleReconnect(1200);
        await sleep(1200);
      }
      await sleep(300);
    }

    state.polling = false;
  }

  function clickElement(element) {
    if (!element) return false;
    try {
      element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      element.click();
      element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return true;
    } catch {
      return false;
    }
  }

  function findButtonByText(textCandidates, selectors = ['button', '[role="button"]', '[role="menuitem"]']) {
    const targets = textCandidates.map((item) => item.toLowerCase());
    const elements = [...document.querySelectorAll(selectors.join(','))];
    return elements.find((element) => {
      const text = String(element.textContent || element.getAttribute('aria-label') || '').trim().toLowerCase();
      return text && targets.some((candidate) => text.includes(candidate));
    }) || null;
  }

  function waitFor(selectors, timeout = 15000) {
    const selectorList = Array.isArray(selectors) ? selectors : [selectors];
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setInterval(() => {
        for (const selector of selectorList) {
          const element = document.querySelector(selector);
          if (element) {
            clearInterval(timer);
            resolve(element);
            return;
          }
        }
        if (Date.now() - started > timeout) {
          clearInterval(timer);
          reject(new Error(`waitFor timeout: ${selectorList.join(', ')}`));
        }
      }, 200);
    });
  }

  async function waitForCondition(check, timeout = 8000, interval = 250) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (check()) return true;
      await sleep(interval);
    }
    return false;
  }

  async function triggerNewChat() {
    const beforeId = getCurrentConversationId();
    const selectors = [
      'button[data-testid="create-new-chat-button"]',
      'button[data-testid="new-chat-button"]',
      'button[data-testid*="new-chat"]',
      'button[aria-label*="New chat"]',
      'button[aria-label*="new chat"]',
      'a[href="/"]',
    ];

    for (const selector of selectors) {
      const button = document.querySelector(selector);
      if (button && clickElement(button)) {
        const ok = await waitForCondition(() => {
          const currentId = getCurrentConversationId();
          return location.pathname === '/' || currentId !== beforeId;
        }, 8000);
        if (ok) return true;
      }
    }

    const fallback = findButtonByText(['new chat', '新对话']);
    if (fallback && clickElement(fallback)) {
      const ok = await waitForCondition(() => location.pathname === '/' || getCurrentConversationId() !== beforeId, 8000);
      if (ok) return true;
    }

    try {
      location.href = 'https://chatgpt.com/';
      return await waitForCondition(() => location.pathname === '/', 8000);
    } catch {
      return false;
    }
  }

  async function deleteCurrentChat() {
    const beforeId = getCurrentConversationId();
    const primaryMenuSelectors = [
      'button[data-testid*="history-item"][data-testid*="options"]',
      'button[data-testid="conversation-menu-button"]',
      'button[aria-label*="conversation options"]',
      'button[aria-label*="Conversation options"]',
      'button[aria-label*="More"]',
      'button[aria-label*="more"]',
    ];

    const activeLink = document.querySelector('a[aria-current="page"]');
    const activeMenuButton = activeLink?.parentElement?.querySelector('button');
    if (activeMenuButton && clickElement(activeMenuButton)) await sleep(300);

    for (const selector of primaryMenuSelectors) {
      const button = document.querySelector(selector);
      if (button && clickElement(button)) {
        await sleep(300);
        break;
      }
    }

    let deleteButton = findButtonByText(['delete chat', 'delete conversation', 'delete', '删除']);
    if (!deleteButton) {
      const moreButton = findButtonByText(['more', 'conversation options', '更多']);
      if (moreButton && clickElement(moreButton)) {
        await sleep(300);
        deleteButton = findButtonByText(['delete chat', 'delete conversation', 'delete', '删除']);
      }
    }

    if (!deleteButton) {
      log.warn('deleteCurrentChat: delete entry not found');
      return false;
    }

    clickElement(deleteButton);
    await sleep(300);

    const confirmButton = findButtonByText(['delete', 'confirm', '删除', '确认']);
    if (confirmButton) clickElement(confirmButton);

    return waitForCondition(() => {
      const currentId = getCurrentConversationId();
      return location.pathname === '/' || !currentId || currentId !== beforeId;
    }, 9000);
  }

  async function openChatById(browserConversationId) {
    if (!browserConversationId) return false;
    if (getCurrentConversationId() === browserConversationId) return true;
    try {
      location.href = `https://chatgpt.com/c/${browserConversationId}`;
      return await waitForCondition(() => getCurrentConversationId() === browserConversationId, 10000);
    } catch {
      return false;
    }
  }

  async function reportControlResult(control, ok, reason = null) {
    await request({
      action: 'controlResult',
      id: control.id,
      ok,
      reason,
      sessionSecret: SESSION_SECRET,
      ...bridgeSnapshot(),
    }, 6000).catch(() => ({}));
  }

  async function runControl(control) {
    if (!control) return;
    if (control.type === 'newChat') {
      const ok = await triggerNewChat();
      if (!ok) log.warn('runControl: newChat not confirmed');
      await reportControlResult(control, ok, ok ? null : 'new_chat_not_confirmed');
      return;
    }
    if (control.type === 'deleteCurrentChat') {
      const ok = await deleteCurrentChat();
      if (!ok) log.warn('runControl: deleteCurrentChat not confirmed');
      await reportControlResult(control, ok, ok ? null : 'delete_not_confirmed');
      return;
    }
    if (control.type === 'openChatById') {
      const ok = await openChatById(control.payload?.browserConversationId);
      if (!ok) log.warn('runControl: openChatById not confirmed');
      await reportControlResult(control, ok, ok ? null : 'open_chat_not_confirmed');
    }
  }

  async function runTask(task) {
    stopCapture();
    state.currentTaskId = task.id;
    state.baselineAssistantCount = countAssistantTurns();
    state.baselineTurnCount = countAllTurns();
    state.capturedText = '';
    state.lastPushedText = '';
    state.lastTextChangeAt = Date.now();
    state.taskStartedAt = Date.now();
    state.streamEndedAt = 0;
    state.lastObservedText = '';
    state.stableObservationCount = 0;

    try {
      await submitPrompt(task.prompt || '');
      log.info('prompt submitted');
      startCaptureLoop(task.id);
    } catch (error) {
      log.err('task execute failed', error);
      const result = await pushUpdate(task.id, '', true, error.message || 'submit failed');
      if (result !== 'session_expired') stopCapture();
    }
  }

  function isComposerElement(element) {
    if (!element) return false;
    const tag = String(element.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT' || element.isContentEditable || element.getAttribute('contenteditable') === 'true';
  }

  function setComposerValue(element, value) {
    if (!isComposerElement(element)) throw new Error('composer element missing');

    const pageWindow = element.ownerDocument?.defaultView || unsafeWindow || window;
    const tag = String(element.tagName || '').toUpperCase();

    if (tag === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(pageWindow.HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(element, value);
      else element.value = value;
      element.dispatchEvent(new pageWindow.InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      element.dispatchEvent(new pageWindow.Event('change', { bubbles: true }));
      return;
    }

    if (tag === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(pageWindow.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(element, value);
      else element.value = value;
      element.dispatchEvent(new pageWindow.InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      element.dispatchEvent(new pageWindow.Event('change', { bubbles: true }));
      return;
    }

    element.focus();
    try {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      const selection = pageWindow.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      element.textContent = value;
      selection.removeAllRanges();
    } catch {
      element.textContent = value;
    }

    element.dispatchEvent(new pageWindow.InputEvent('beforeinput', { bubbles: true, data: value, inputType: 'insertText' }));
    element.dispatchEvent(new pageWindow.InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    element.dispatchEvent(new pageWindow.Event('change', { bubbles: true }));
  }

  async function submitPrompt(prompt) {
    const composerSelectors = [
      '#prompt-textarea',
      'textarea',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"]',
    ];

    const composer = await waitFor(composerSelectors, 15000);
    composer.focus();
    setComposerValue(composer, prompt);
    await sleep(120);

    const sendButton = document.querySelector([
      '[data-testid="send-button"]',
      'button[aria-label*="Send message"]',
      'button[aria-label*="Send"]',
      'form button[type="submit"]',
    ].join(','));

    if (sendButton && !sendButton.disabled) {
      clickElement(sendButton);
    } else {
      const pageWindow = composer.ownerDocument?.defaultView || unsafeWindow || window;
      composer.dispatchEvent(new pageWindow.KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', which: 13, keyCode: 13, bubbles: true,
      }));
      composer.dispatchEvent(new pageWindow.KeyboardEvent('keyup', {
        key: 'Enter', code: 'Enter', which: 13, keyCode: 13, bubbles: true,
      }));
    }

    const submitted = await waitForUserTurn(10000);
    if (!submitted) throw new Error('submit not confirmed on ChatGPT page');
  }

  async function waitForUserTurn(timeout = 10000) {
    const started = Date.now();
    const baseline = state.baselineTurnCount;
    while (Date.now() - started < timeout) {
      if (countAllTurns() > baseline) return true;
      const composer = document.querySelector('#prompt-textarea, textarea, div[contenteditable="true"][role="textbox"], div[contenteditable="true"]');
      if (composer) {
        const rawValue = 'value' in composer ? composer.value : (composer.textContent || '');
        if (!String(rawValue).trim()) return true;
      }
      await sleep(250);
    }
    return false;
  }

  function countAllTurns() {
    return document.querySelectorAll('article[data-testid^="conversation-turn"], [data-message-author-role]').length;
  }

  function getAssistantNodes() {
    const explicit = [...document.querySelectorAll('[data-message-author-role="assistant"]')];
    if (explicit.length) return explicit;
    const turns = [...document.querySelectorAll('article[data-testid^="conversation-turn"]')];
    return turns.filter((_, index) => index % 2 === 1);
  }

  function countAssistantTurns() {
    return getAssistantNodes().length;
  }

  function getTargetAssistantNode() {
    const nodes = getAssistantNodes();
    return nodes[state.baselineAssistantCount] || null;
  }

  function isElementVisible(element) {
    if (!element) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function nodeText(node) {
    return (node?.innerText || node?.textContent || '').replace(/\u200b/g, '').trim();
  }

  function normalizeCaptureText(text) {
    return String(text || '')
      .replace(/\r/g, '')
      .replace(/\u200b/g, '')
      .trim();
  }

  function scoreCapturedText(text) {
    const value = normalizeCaptureText(text);
    if (!value) return 0;
    const mathBlocks = (value.match(/\$\$/g) || []).length;
    const codeBlocks = (value.match(/```/g) || []).length;
    const lines = value.split('\n').length;
    return value.length + (mathBlocks * 24) + (codeBlocks * 12) + lines;
  }

  function chooseBetterCapturedText(previousText, nextText) {
    const previous = String(previousText || '');
    const next = String(nextText || '');
    const previousNormalized = normalizeCaptureText(previous);
    const nextNormalized = normalizeCaptureText(next);

    if (!previousNormalized) return next;
    if (!nextNormalized) return previous;
    if (previousNormalized === nextNormalized) return next.length >= previous.length ? next : previous;
    if (nextNormalized.includes(previousNormalized)) return next;
    if (previousNormalized.includes(nextNormalized)) return previous;

    return scoreCapturedText(next) >= scoreCapturedText(previous) ? next : previous;
  }

  function mergeCapturedText(nextText) {
    const merged = chooseBetterCapturedText(state.capturedText, nextText);
    if (merged !== state.capturedText) {
      state.capturedText = merged;
      state.lastTextChangeAt = Date.now();
      return true;
    }
    return false;
  }

  function bestKnownText(nextText = '') {
    return chooseBetterCapturedText(
      chooseBetterCapturedText(state.lastPushedText, state.capturedText),
      nextText,
    );
  }

  function hasStopButton() {
    const button = document.querySelector('button[aria-label*="Stop"], button[data-testid="stop-button"], button[aria-label*="停止"]');
    return Boolean(button && !button.disabled && isElementVisible(button));
  }

  async function pushUpdate(taskId, text, isDone = false, error = null) {
    if (!taskId) return 'noop';
    const resolvedText = bestKnownText(text);
    if (!isDone && error == null && resolvedText === state.lastPushedText) return 'skipped';

    const response = await request({
      action: 'update',
      id: taskId,
      text: resolvedText,
      isDone,
      error,
      sessionSecret: SESSION_SECRET,
      ...bridgeSnapshot(),
    }, 6000).catch(() => ({ error: 'REQUEST_FAILED' }));

    if (response?.error === 'SESSION_EXPIRED') {
      state.isConnected = false;
      stopHeartbeat();
      scheduleReconnect(500);
      return 'session_expired';
    }

    if (response?.status === 'ok' || response?.status === 'ignored') {
      state.lastPushedText = resolvedText;
      return 'ok';
    }

    return response?.error ? 'error' : 'ok';
  }

  function parseStream(allText) {
    let responseText = '';
    let incrementalText = '';
    for (const line of allText.split('\n')) {
      if (line.startsWith('data: {"message')) {
        try {
          const data = JSON.parse(line.slice(6));
          if (data.message?.content?.content_type === 'text') {
            const candidate = Array.isArray(data.message.content.parts)
              ? data.message.content.parts.join('\n')
              : '';
            responseText = chooseBetterCapturedText(responseText, candidate);
          }
        } catch {}
      } else if (line.startsWith('data: {')) {
        try {
          let data = JSON.parse(line.slice(6));
          if (Array.isArray(data.v)) {
            data = data.v.find((item) => item.p === '/message/content/parts/0');
          }
          if (data && typeof data.v === 'string') {
            incrementalText += data.v;
            responseText = chooseBetterCapturedText(responseText, incrementalText);
          }
        } catch {}
      }
    }
    return normalizeCaptureText(responseText);
  }

  function installNetworkHook() {
    const pageWindow = unsafeWindow || window;
    const originalFetch = pageWindow.fetch;
    if (!originalFetch || originalFetch.__wordBridgePatched) return;

    const patched = new Proxy(originalFetch, {
      apply(target, thisArg, args) {
        const fetchPromise = Reflect.apply(target, thisArg, args);
        const input = args[0];
        const url = typeof input === 'string' ? input : (input?.url || '');

        if (state.currentTaskId && /conversation|backend-api|responses/.test(url)) {
          fetchPromise.then(async (response) => {
            if (!response.ok || !response.body || !state.currentTaskId) return;
            const reader = response.clone().body.getReader();
            const decoder = new TextDecoder();
            let allText = '';
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                allText += decoder.decode(value, { stream: true });
                const parsed = parseStream(allText);
                if (parsed && mergeCapturedText(parsed)) {
                  pushUpdate(state.currentTaskId, state.capturedText, false).catch(() => {});
                }
              }
              state.streamEndedAt = Date.now();
            } catch {}
          }).catch(() => {});
        }

        return fetchPromise;
      },
    });

    patched.__wordBridgePatched = true;
    patched.toString = () => 'function fetch() { [native code] }';
    pageWindow.fetch = patched;
  }

  function stopCaptureWatchers() {
    if (state.observeTimer) clearInterval(state.observeTimer);
    if (state.observer) state.observer.disconnect();
    state.observeTimer = null;
    state.observer = null;
  }

  function startCaptureLoop(taskId) {
    stopCaptureWatchers();
    state.currentTaskId = taskId;

    const scanAndPush = async () => {
      if (!state.currentTaskId || state.currentTaskId !== taskId) return;

      const targetNode = getTargetAssistantNode();
      const domText = nodeText(targetNode);
      if (domText) mergeCapturedText(domText);
      const text = bestKnownText(domText);

      if (text !== state.lastObservedText) {
        state.lastObservedText = text;
        state.stableObservationCount = text ? 1 : 0;
      } else if (text) {
        state.stableObservationCount += 1;
      }

      if (text && text !== state.lastPushedText) {
        await pushUpdate(taskId, text, false);
      }

      const noResponseTimeout = !targetNode && !normalizeCaptureText(state.capturedText) && (Date.now() - state.taskStartedAt > 45000);
      if (noResponseTimeout) {
        const result = await pushUpdate(taskId, '', true, 'prompt submitted but no assistant response detected');
        if (result !== 'session_expired') stopCapture();
        return;
      }

      const stableMs = Date.now() - state.lastTextChangeAt;
      const streamEndedMs = state.streamEndedAt ? (Date.now() - state.streamEndedAt) : 0;
      const canFinalize = Boolean(normalizeCaptureText(text))
        && !hasStopButton()
        && (
          (state.streamEndedAt && stableMs > 2200 && streamEndedMs > 2200 && state.stableObservationCount >= 4)
          || (stableMs > 5200 && (Date.now() - state.taskStartedAt > 6000) && state.stableObservationCount >= 6)
        );

      if (canFinalize) {
        const result = await pushUpdate(taskId, text, true, null);
        if (result !== 'session_expired') stopCapture();
      }
    };

    state.observeTimer = setInterval(() => {
      scanAndPush().catch(() => {});
    }, 450);
    state.observer = new MutationObserver(() => {
      scanAndPush().catch(() => {});
    });
    state.observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  function stopCapture() {
    stopCaptureWatchers();
    state.currentTaskId = null;
    state.baselineAssistantCount = 0;
    state.baselineTurnCount = 0;
    state.capturedText = '';
    state.lastPushedText = '';
    state.lastTextChangeAt = 0;
    state.taskStartedAt = 0;
    state.streamEndedAt = 0;
    state.lastObservedText = '';
    state.stableObservationCount = 0;
  }

  async function boot() {
    registerMenu();
    setupCrossTabListener();
    if (!document.body) await waitFor('body', 15000).catch(() => null);
    ensureStyles();
    await sleep(1200);
    await maybePromptThenConnect();
  }

  installNetworkHook();

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.isRunning && hasLock() && !state.isConnected) {
      scheduleReconnect(200);
    }
  });

  window.addEventListener('beforeunload', () => {
    disconnect().catch(() => {});
  });

  if (document.readyState === 'complete') {
    boot().catch((error) => log.err(error));
  } else {
    window.addEventListener('load', () => {
      boot().catch((error) => log.err(error));
    }, { once: true });
  }
})();
