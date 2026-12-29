/* ============================================================
   MESHTEQ CHAT WIDGET: Aiden (v5 behaviour, one copy for every page)

   Flow:
     1. Visitor fills form → lead stored locally, greeting shown instantly (no API call)
     2. Each message → POST to worker → OpenAI reply
     3. After each bot reply → "Anything else?" buttons appear
        · "Yes, continue" → dismiss buttons, focus input
        · "End chat"      → send ONE summary to worker → Discord → close widget
     4. Closing the chat window also triggers the summary (safety net).
        lastSummarizedUserCount ensures the same questions are sent only once.
   ============================================================ */
(function () {
  'use strict';

  // ── CONFIG ────────────────────────────────────────────────
  const WORKER_URL  = 'https://chat.meshteq.com';
  const SESSION_KEY = 'mq_chat_v5';
  const REQUEST_TIMEOUT_MS = 12000;
  // ─────────────────────────────────────────────────────────

  // ── MARKUP ────────────────────────────────────────────────
  document.body.insertAdjacentHTML('beforeend', `
<div id="mq-chat-root">
  <div id="mq-panel" role="dialog" aria-label="Chat with Meshteq">
    <div id="mq-header">
      <div class="mq-avatar" aria-hidden="true">A</div>
      <div class="mq-header-info">
        <div class="mq-header-name">Aiden · Meshteq</div>
        <div class="mq-header-status"><span class="mq-dot"></span>Online · Replies instantly</div>
      </div>
      <span class="mq-powered">AI</span>
      <button type="button" id="mq-close" aria-label="Close chat">✕</button>
    </div>

    <!-- Pre-chat form -->
    <div id="mq-prechat">
      <div class="mq-prechat-intro">
        <strong>Before we chat</strong>
        Share a few details so our team can follow up with you.
      </div>
      <div class="mq-field">
        <label for="mq-f-name">Full Name <span class="mq-req">*</span></label>
        <input type="text" id="mq-f-name" placeholder="e.g. Ahmad Razali" autocomplete="name" aria-required="true" aria-describedby="mq-err-name">
        <div class="mq-field-error" id="mq-err-name">Please enter your name</div>
      </div>
      <div class="mq-field">
        <label for="mq-f-company">Company <span class="mq-optional">(optional)</span></label>
        <input type="text" id="mq-f-company" placeholder="e.g. Petronas" autocomplete="organization">
      </div>
      <div class="mq-field-row">
        <div class="mq-field">
          <label for="mq-f-email">Email <span class="mq-req">*</span></label>
          <input type="email" id="mq-f-email" placeholder="you@company.com" autocomplete="email" aria-required="true" aria-describedby="mq-err-email">
          <div class="mq-field-error" id="mq-err-email">Enter a valid email</div>
        </div>
        <div class="mq-field">
          <label for="mq-f-phone">Phone <span class="mq-optional">(optional)</span></label>
          <input type="tel" id="mq-f-phone" placeholder="+60 12 345 6789" autocomplete="tel">
        </div>
      </div>
      <button type="button" id="mq-prechat-submit">Start Chat <span aria-hidden="true">→</span></button>
    </div>

    <!-- Chat view (hidden until form submitted) -->
    <div id="mq-messages" class="mq-hidden" role="log" aria-live="polite"></div>
    <div id="mq-input-wrap" class="mq-hidden">
      <textarea id="mq-input" placeholder="Type a message..." aria-label="Message" rows="1" maxlength="1000"></textarea>
      <button type="button" id="mq-send" aria-label="Send">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M22 2L11 13M22 2L15 22L11 13M22 2L2 9L11 13" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </div>

    <div id="mq-footer">
      <a href="mailto:sales@meshteq.com">sales@meshteq.com</a> · <a href="https://meshteq.com" target="_blank" rel="noopener">meshteq.com</a>
    </div>
  </div>

  <button type="button" id="mq-bubble" aria-expanded="false" aria-controls="mq-panel">
    <i aria-hidden="true">A</i><span id="mq-bubble-text">Ask Aiden</span>
    <span id="mq-badge" aria-hidden="true">1</span>
  </button>
</div>`);

  // State
  let isOpen = false, isTyping = false, chatStarted = false, chatEnded = false, chatPaused = false;
  let awaitingConfirm = false; // true while a followup/resume prompt is shown — blocks handleSend
  let history = [], lead = {}, sessionId = uid();
  let lastSummarizedUserCount = 0;
  let sendSummary = () => {}; // hoisted — assigned in init()
  let opener = null;          // where the keyboard goes back to when the panel closes

  // Elements
  const $ = id => document.getElementById(id);
  const root      = $('mq-chat-root');
  const bubble    = $('mq-bubble');
  const bubbleTxt = $('mq-bubble-text');
  const badge     = $('mq-badge');
  const panel     = $('mq-panel');
  const closeBtn  = $('mq-close');
  const prechat   = $('mq-prechat');
  const msgs      = $('mq-messages');
  const inputWrap = $('mq-input-wrap');
  const input     = $('mq-input');
  const sendBtn   = $('mq-send');
  const submitBtn = $('mq-prechat-submit');
  const fName     = $('mq-f-name');
  const fCompany  = $('mq-f-company');
  const fEmail    = $('mq-f-email');
  const fPhone    = $('mq-f-phone');
  const errName   = $('mq-err-name');
  const errEmail  = $('mq-err-email');

  // ── INIT ─────────────────────────────────────────────────
  function init() {
    // Restore session
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}');
      if (s.chatStarted && !s.chatEnded) {
        chatStarted = true;
        lead        = s.lead                    || {};
        history     = s.history                 || [];
        sessionId   = s.sessionId               || sessionId;
        chatPaused  = s.chatPaused              || false;
        lastSummarizedUserCount = s.lastSummarizedUserCount || 0;
        showChatView();
        input.readOnly = chatPaused;
        sendBtn.disabled = chatPaused;
        history.forEach(m => appendMsg(m.role === 'user' ? 'user' : 'bot', m.content, false));
      }
    } catch (e) {}

    if (!chatStarted) setTimeout(() => badge.classList.add('show'), 3000);

    sendSummary = () => {
      if (!chatStarted || history.length === 0) return;

      const userQuestions = history
        .filter(m => m.role === 'user' && typeof m.content === 'string' && m.content.trim())
        .map(m => m.content.trim());

      if (userQuestions.length === 0) return;
      if (userQuestions.length <= lastSummarizedUserCount) return;

      const botAnswers = history
        .filter(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())
        .map(m => m.content.trim());

      lastSummarizedUserCount = userQuestions.length;
      saveSession();

      fetch(WORKER_URL, {
        method:    'POST',
        headers:   { 'Content-Type': 'application/json' },
        body:      JSON.stringify({
          type: 'summary',
          history,
          lead,
          sessionId,
          userQuestions,
          botAnswers
        }),
        keepalive: true
      }).catch(() => {});
    };

    bindEvents();
    fitToScreen();
  }

  // ── EVENTS ───────────────────────────────────────────────
  function bindEvents() {
    bubble.addEventListener('click', togglePanel);
    closeBtn.addEventListener('click', () => togglePanel(false));
    submitBtn.addEventListener('click', handleFormSubmit);
    [fName, fEmail, fCompany, fPhone].forEach(el =>
      el.addEventListener('keydown', e => { if (e.key === 'Enter') handleFormSubmit(); })
    );
    sendBtn.addEventListener('click', handleSend);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 100) + 'px';
    });

    // "Ask Aiden" buttons in the page. They stay hidden when there is no JavaScript.
    document.querySelectorAll('[data-aiden-open]').forEach(btn => {
      btn.hidden = false;
      btn.addEventListener('click', () => {
        if (!isOpen) togglePanel(true);
        else (chatStarted ? input : fName).focus();
      });
    });

    document.addEventListener('keydown', e => {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        // An open page menu takes Escape first.
        if (document.querySelector('.site-nav') && menuIsOpen()) return;
        e.preventDefault();
        togglePanel(false);
      } else if (e.key === 'Tab' && fullScreen.matches) {
        keepTabInside(e);
      }
    });

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', () => {
        fitToScreen();
        if (isOpen && chatStarted) scrollToBottom(); // the keyboard opened or closed
      });
      window.visualViewport.addEventListener('scroll', fitToScreen);
    }
  }

  // ── SCREEN AND KEYBOARD HELPERS ──────────────────────────
  // Same condition as in aiden.css: here the panel covers the whole screen.
  const fullScreen = window.matchMedia('(max-width: 620px), (max-height: 620px)');

  function menuIsOpen() {
    try { return !!document.querySelector('.site-nav:popover-open'); } catch (e) { return false; }
  }

  // Keeps the panel inside the part of the screen the phone keyboard leaves free.
  function fitToScreen() {
    const v = window.visualViewport;
    if (!v) return;
    root.style.setProperty('--mq-h', v.height + 'px');
    root.style.setProperty('--mq-top', v.offsetTop + 'px');
  }

  // Waits for the opening movement. A panel closed again in that time must not take the focus.
  function focusSoon(target) {
    setTimeout(() => { if (isOpen) target()?.focus(); }, 300);
  }

  function keepTabInside(e) {
    const stops = Array.from(panel.querySelectorAll('a[href], button, input, textarea'))
      .filter(el => !el.disabled && el.getClientRects().length);
    if (!stops.length) return;
    const first = stops[0], last = stops[stops.length - 1];
    const inside = panel.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
  }

  function togglePanel(forceState, options = {}) {
    const wasOpen = isOpen;
    const suppressSummary = !!options.suppressSummary;

    isOpen = typeof forceState === 'boolean' ? forceState : !isOpen;
    if (isOpen && !wasOpen) opener = document.activeElement;
    bubble.classList.toggle('open', isOpen);
    panel.classList.toggle('open', isOpen);
    root.classList.toggle('mq-open', isOpen);
    bubble.setAttribute('aria-expanded', String(isOpen));
    bubbleTxt.textContent = isOpen ? 'Close chat' : 'Ask Aiden';

    if (isOpen) {
      badge.classList.remove('show');
      fitToScreen();
      if (!chatStarted) {
        focusSoon(() => fName);
      } else if (chatPaused && !chatEnded) {
        showResumePrompt();
        focusSoon(() => msgs.querySelector('.mq-resume-wrap .mq-btn-more'));
      } else if (!chatEnded) {
        input.readOnly = false;
        sendBtn.disabled = false;
        clearResumePrompt();
        focusSoon(() => input);
      }
      if (chatStarted) scrollToBottom();
    }

    if (wasOpen && !isOpen && chatStarted && !chatEnded) {
      chatPaused = true;
      awaitingConfirm = false;
      input.readOnly = true;
      sendBtn.disabled = true;
      clearFollowups();
      clearResumePrompt();
      saveSession();
      if (!suppressSummary) sendSummary();
    }

    // Give the keyboard back to where it came from, unless the visitor has moved elsewhere.
    if (wasOpen && !isOpen) {
      const at = document.activeElement;
      if (!at || at === document.body || root.contains(at)) {
        const back = opener && opener !== document.body && !root.contains(opener) ? opener : bubble;
        back.focus({ preventScroll: true });
      }
    }
  }

  // ── PRE-CHAT FORM ────────────────────────────────────────
  // Local start only (no API call) to avoid any first-message Discord side effects.
  function handleFormSubmit() {
    if (isTyping) return;
    let valid = true;

    const nameVal  = fName.value.trim();
    const emailVal = fEmail.value.trim();

    if (!nameVal) {
      fName.classList.add('error'); errName.classList.add('show'); valid = false;
    } else { fName.classList.remove('error'); errName.classList.remove('show'); }

    if (!emailVal || !validEmail(emailVal)) {
      fEmail.classList.add('error'); errEmail.classList.add('show'); valid = false;
    } else { fEmail.classList.remove('error'); errEmail.classList.remove('show'); }

    fName.setAttribute('aria-invalid', String(fName.classList.contains('error')));
    fEmail.setAttribute('aria-invalid', String(fEmail.classList.contains('error')));

    if (!valid) return;

    lead = {
      name:    nameVal,
      company: fCompany.value.trim() || null,
      email:   emailVal,
      phone:   fPhone.value.trim()   || null
    };

    chatStarted = true;
    chatEnded = false;
    chatPaused = false;
    showChatView();

    const first = lead.name.split(' ')[0] || 'there';
    const co = lead.company ? ` from ${lead.company}` : '';
    const greeting = `Hi ${first}${co}! 👋 Thanks for reaching out — I'm Aiden, Meshteq's virtual assistant.\n\nHow can I help you today?`;
    appendMsg('bot', greeting);
    history.push({ role: 'assistant', content: greeting });
    showFollowup();
    saveSession();
    input.focus();
  }

  function showChatView() {
    prechat.classList.add('mq-hidden');
    msgs.classList.remove('mq-hidden');
    inputWrap.classList.remove('mq-hidden');
  }

  // ── CHAT ─────────────────────────────────────────────────
  // Sends: POST { message, history, lead, sessionId }
  // Worker: calls OpenAI, posts 💬 to Discord after turn 1 + every 3 turns
  async function handleSend() {
    const text = input.value.trim();
    if (!text || isTyping || chatEnded || awaitingConfirm) return;

    clearFollowups();
    input.value = '';
    input.style.height = 'auto';
    appendMsg('user', text);
    setLoading(true);
    showTyping();

    try {
      const data = await fetchWorkerJson({
        message: text,
        history: history.slice(-12),
        lead,
        sessionId
      });
      removeTyping();

      history.push({ role: 'user', content: text });
      if (data.reply) {
        appendMsg('bot', data.reply);
        history.push({ role: 'assistant', content: data.reply });
        showFollowup();
      }
      saveSession();

    } catch (err) {
      removeTyping();
      history.push({ role: 'user', content: text });
      appendMsg('bot', networkFailureMessage(err));
      showFollowup();
      console.error('Chat error:', err);
    } finally {
      setLoading(false);
    }
  }

  // ── UI ───────────────────────────────────────────────────
  function appendMsg(role, content, scroll = true) {
    const w = document.createElement('div');
    w.className = `mq-msg ${role}`;
    const b = document.createElement('div');
    b.className = 'mq-bubble';
    b.innerHTML = md(content);
    const t = document.createElement('div');
    t.className = 'mq-time';
    t.textContent = fmtTime(new Date());
    w.appendChild(b); w.appendChild(t);
    msgs.appendChild(w);
    if (scroll) scrollToBottom();
  }

  function showTyping() {
    if (msgs.querySelector('.mq-typing-msg')) return;
    const w = document.createElement('div');
    w.className = 'mq-msg bot mq-typing-msg';
    const b = document.createElement('div');
    b.className = 'mq-bubble';
    b.innerHTML = '<div class="mq-typing-dots"><span></span><span></span><span></span></div>';
    w.appendChild(b); msgs.appendChild(w); scrollToBottom();
  }
  function removeTyping()  { const el = msgs.querySelector('.mq-typing-msg'); if (el) el.remove(); }
  function setLoading(v)   {
    isTyping = v;
    if (v) {
      sendBtn.disabled = true;
      input.readOnly = true;
      return;
    }
    // Keep the input locked while a confirmation prompt is active or after chat end.
    if (awaitingConfirm || chatEnded) return;
    sendBtn.disabled = false;
    input.readOnly = false;
  }
  function scrollToBottom(){ requestAnimationFrame(() => { msgs.scrollTop = msgs.scrollHeight; }); }

  async function fetchWorkerJson(payload) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      const raw = await res.text();
      let data = {};
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch {
          throw new Error('INVALID_JSON');
        }
      }

      if (!res.ok) throw new Error(`HTTP_${res.status}`);
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('TIMEOUT');
      if (err instanceof TypeError) throw new Error('WORKER_UNREACHABLE');
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function networkFailureMessage(err) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return "Your device appears to be offline. Please reconnect and try again, or email **sales@meshteq.com**.";
    }

    const code = String(err && err.message ? err.message : '');
    const blockedOrTimedOut = [
      'WORKER_UNREACHABLE', 'TIMEOUT', 'HTTP_522', 'HTTP_523',
      'HTTP_524', 'HTTP_530', 'HTTP_502', 'HTTP_503', 'HTTP_504'
    ];
    if (blockedOrTimedOut.includes(code)) {
      return "I can't reach the chat service from this network right now. Please try mobile data or another WiFi, or email **sales@meshteq.com** and we will assist immediately.";
    }

    return "I'm having trouble connecting right now. Please email **sales@meshteq.com** directly.";
  }

  function clearFollowups() {
    msgs.querySelectorAll('.mq-followup-wrap').forEach(el => el.remove());
  }

  function clearResumePrompt() {
    msgs.querySelectorAll('.mq-resume-wrap').forEach(el => el.remove());
  }

  function showResumePrompt() {
    clearResumePrompt();
    clearFollowups();
    awaitingConfirm = true;
    input.readOnly = true;
    sendBtn.disabled = true;

    const wrap = document.createElement('div');
    wrap.className = 'mq-msg bot mq-followup-wrap mq-resume-wrap';
    wrap.innerHTML = '<div class="mq-followup"><span>Continue your previous chat?</span><div class="mq-followup-btns"><button type="button" class="mq-btn-more">Yes, continue</button><button type="button" class="mq-btn-end">No, close</button></div></div>';
    msgs.appendChild(wrap);

    wrap.querySelector('.mq-btn-more').addEventListener('click', () => {
      wrap.remove();
      chatPaused = false;
      awaitingConfirm = false;
      input.readOnly = false;
      sendBtn.disabled = false;
      saveSession();
      input.focus();
      scrollToBottom();
    });

    wrap.querySelector('.mq-btn-end').addEventListener('click', () => {
      wrap.remove();
      awaitingConfirm = false;
      chatPaused = false;
      isOpen = true; // prevent togglePanel from re-triggering summary
      togglePanel(false, { suppressSummary: true });
    });

    scrollToBottom();
  }

  function showFollowup() {
    clearResumePrompt();
    clearFollowups();
    awaitingConfirm = true;
    input.readOnly = true;
    sendBtn.disabled = true;

    const wrap = document.createElement('div');
    wrap.className = 'mq-msg bot mq-followup-wrap';
    wrap.innerHTML = '<div class="mq-followup"><span>Anything else?</span><div class="mq-followup-btns"><button type="button" class="mq-btn-more">Yes, continue</button><button type="button" class="mq-btn-end">End chat</button></div></div>';
    msgs.appendChild(wrap);

    wrap.querySelector('.mq-btn-more').addEventListener('click', () => {
      wrap.remove();
      awaitingConfirm = false;
      input.readOnly = false;
      sendBtn.disabled = false;
      input.focus();
      scrollToBottom();
    });

    wrap.querySelector('.mq-btn-end').addEventListener('click', endChat);
    scrollToBottom();
  }

  function endChat() {
    if (chatEnded) return;
    chatEnded = false;
    chatPaused = true;
    awaitingConfirm = false;
    input.focus(); // the pressed button is about to be removed
    clearFollowups();
    clearResumePrompt();
    sendSummary();
    appendMsg('bot', 'Thank you for chatting with Meshteq. Our team will follow up shortly.');
    input.readOnly = true;
    sendBtn.disabled = true;
    saveSession();
    // Close panel while preserving paused session so reopen shows resume prompt.
    isOpen = true;
    setTimeout(() => togglePanel(false, { suppressSummary: true }), 1500);
  }

  // ── MARKDOWN ─────────────────────────────────────────────
  function md(t) {
    if (!t) return '';
    return t
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
      .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
      .replace(/\*(.+?)\*/g,'<em>$1</em>')
      .replace(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
        '<a href="mailto:$1">$1</a>')
      .replace(/(https?:\/\/[^\s]+)/g,
        '<a href="$1" target="_blank" rel="noopener">$1</a>')
      .replace(/\n/g,'<br>');
  }

  // ── SESSION ──────────────────────────────────────────────
  function saveSession() {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        chatStarted,
        chatEnded,
        chatPaused,
        lead,
        sessionId,
        lastSummarizedUserCount,
        history: history.slice(-20)
      }));
    } catch (e) {}
  }

  // ── UTILS ────────────────────────────────────────────────
  function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
  function fmtTime(d)    { return d.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }); }
  function uid()         { return Date.now().toString(36) + Math.random().toString(36).slice(2,8); }

  init();
})();
