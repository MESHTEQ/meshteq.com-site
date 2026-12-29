/* ============================================================
   MESHTEQ CHAT WIDGET: Aiden (one copy for every page)

   Flow:
     1. Visitor fills the form and passes the human check. "Start Chat" opens a session on the server.
        The server makes the session id and keeps the conversation. The greeting is shown at once.
     2. Each message goes to the server with the session id only. No history is sent.
     3. After each reply the "Anything else?" buttons appear
        · "Yes, continue" → dismiss buttons, focus input
        · "End chat"      → ask the server for ONE summary to the team → close widget
     4. Closing the chat window also asks for the summary. If the tab is closed, the server does it later.
     5. A summary ends the session. Going on afterwards asks for the human check again.
   ============================================================ */
(function () {
  'use strict';

  // ── CONFIG ────────────────────────────────────────────────
  const WORKER_URL  = 'https://chat.meshteq.com';
  const SITE_KEY    = '0x4AAAAAAHH1HXs3ohqMF1Gw'; // Cloudflare Turnstile widget "meshteq-com-aiden" (public)
  const CHECK_ACTION = 'aiden-chat';            // the server refuses a check with another action
  const CHECK_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  const SESSION_KEY = 'mq_chat_v6';
  const REQUEST_TIMEOUT_MS = 35000; // the server itself stops after 8 s (check) and 20 s (answer)
  const CHECK_LOAD_MS = 15000;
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

    <div id="mq-off" class="mq-hidden">Chat is not available at the moment. Please write to <a href="mailto:sales@meshteq.com">sales@meshteq.com</a>.</div>

    <!-- Pre-chat form -->
    <div id="mq-prechat">
      <div class="mq-prechat-intro">
        <strong>Before we chat</strong>
        Share a few details so our team can follow up with you.
      </div>
      <div class="mq-field">
        <label for="mq-f-name">Full Name <span class="mq-req">*</span></label>
        <input type="text" id="mq-f-name" placeholder="e.g. Ahmad Razali" autocomplete="name" maxlength="80" aria-required="true" aria-describedby="mq-err-name">
        <div class="mq-field-error" id="mq-err-name">Please enter your name</div>
      </div>
      <div class="mq-field">
        <label for="mq-f-company">Company <span class="mq-optional">(optional)</span></label>
        <input type="text" id="mq-f-company" placeholder="e.g. your company" autocomplete="organization" maxlength="120">
      </div>
      <div class="mq-field-row">
        <div class="mq-field">
          <label for="mq-f-email">Email <span class="mq-req">*</span></label>
          <input type="email" id="mq-f-email" placeholder="you@company.com" autocomplete="email" maxlength="160" aria-required="true" aria-describedby="mq-err-email">
          <div class="mq-field-error" id="mq-err-email">Enter a valid email</div>
        </div>
        <div class="mq-field">
          <label for="mq-f-phone">Phone <span class="mq-optional">(optional)</span></label>
          <input type="tel" id="mq-f-phone" placeholder="+60 12 345 6789" autocomplete="tel" maxlength="40">
        </div>
      </div>
      <div class="mq-check" id="mq-check"></div>
      <div class="mq-check-note" id="mq-check-note" role="status"></div>
      <button type="button" id="mq-prechat-submit">Start Chat <span aria-hidden="true">→</span></button>
      <p class="mq-privacy">Your details go to the Meshteq team. Your questions are answered by an AI service (OpenAI). See our <a href="/governance/meshteq-data-ownership-privacy-policy.html" target="_blank" rel="noopener">privacy policy</a>.</p>
    </div>

    <!-- Chat view (hidden until form submitted) -->
    <div id="mq-messages" class="mq-hidden" role="log" aria-live="polite"></div>
    <div id="mq-recheck" class="mq-hidden">
      <div class="mq-check-note" id="mq-recheck-note" role="status"></div>
      <div class="mq-check" id="mq-recheck-box"></div>
      <button type="button" class="mq-btn-more mq-hidden" id="mq-recheck-again">Try again</button>
    </div>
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
  let history = [], lead = {};  // history is only for the words on screen; the server has its own
  let sessionId = '';           // made by the server
  let sessionOpen = false;      // false: the next message needs a new human check first
  let asked = 0;                // questions the server accepted in this session
  let starting = false;         // a session is being opened
  let startWanted = false;      // "Start Chat" was pressed before the human check was ready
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
  const offNote   = $('mq-off');
  const checkBox  = $('mq-check');
  const checkNote = $('mq-check-note');
  const recheck      = $('mq-recheck');
  const recheckNote  = $('mq-recheck-note');
  const recheckBox   = $('mq-recheck-box');
  const recheckAgain = $('mq-recheck-again');

  const CHAT_READY = !SITE_KEY.startsWith('REPLACE');

  // ── INIT ─────────────────────────────────────────────────
  function init() {
    if (!CHAT_READY) {
      prechat.classList.add('mq-hidden');
      offNote.classList.remove('mq-hidden');
      root.classList.add('mq-is-off');
    } else restoreSession();

    if (!chatStarted) setTimeout(() => { if (!isOpen && !chatStarted) badge.classList.add('show'); }, 3000);

    bindEvents();
    fitToScreen();
  }

  function restoreSession() {
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}');
      if (!s.chatStarted || s.chatEnded) return;
      chatStarted = true;
      lead        = s.lead        || {};
      history     = s.history     || [];
      sessionId   = s.sessionId   || '';
      sessionOpen = !!s.sessionOpen;
      asked       = s.asked       || 0;
      chatPaused  = s.chatPaused  || false;
      showChatView();
      input.readOnly = chatPaused;
      sendBtn.disabled = chatPaused;
      history.forEach(m => appendMsg(m.role === 'user' ? 'user' : 'bot', m.content, false));
    } catch (e) {}
  }

  // Asks the server to send its own record of this chat to the team. Once: it ends the session.
  function sendSummary() {
    if (!sessionOpen || asked === 0) return;
    sessionOpen = false;
    saveSession();
    fetch(WORKER_URL, {
      method:    'POST',
      headers:   { 'Content-Type': 'application/json' },
      body:      JSON.stringify({ type: 'summary', sessionId }),
      keepalive: true
    }).catch(() => {});
  }

  // ── EVENTS ───────────────────────────────────────────────
  function bindEvents() {
    bubble.addEventListener('click', togglePanel);
    closeBtn.addEventListener('click', () => togglePanel(false));
    submitBtn.addEventListener('click', handleFormSubmit);
    [fName, fEmail, fCompany, fPhone].forEach(el =>
      el.addEventListener('keydown', e => { if (e.key === 'Enter') handleFormSubmit(); })
    );
    recheckAgain.addEventListener('click', () => askCheckAgain());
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
        else firstField().focus();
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

  function firstField() {
    return !CHAT_READY ? closeBtn : chatStarted ? input : fName;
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
        if (CHAT_READY) startFormCheck();
        focusSoon(firstField);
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

    if (wasOpen && !isOpen) startWanted = false; // a check that is ready later must not start a closed chat
    if (wasOpen && !isOpen && chatStarted && !chatEnded) {
      hideRecheck();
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

  // ── HUMAN CHECK (Cloudflare Turnstile) ───────────────────
  // The script is loaded when the visitor opens the chat, not before. One check at a time:
  // in the form, or above the message box when the session has ended.
  let checkScript = null, checkId = null, checkTurn = 0, checkToken = '';

  function loadCheck() {
    return checkScript ||= new Promise((ready, failed) => {
      const tag = document.createElement('script');
      const stop = () => { clearTimeout(timer); tag.remove(); checkScript = null; failed(new Error('CHECK_NOT_LOADED')); };
      const timer = setTimeout(stop, CHECK_LOAD_MS);
      tag.src = CHECK_SCRIPT;
      tag.async = true;
      tag.onerror = stop;
      tag.onload = () => { if (!window.turnstile) return stop(); clearTimeout(timer); ready(window.turnstile); };
      document.head.append(tag);
    });
  }

  async function showCheck(box, passed, failed) {
    removeCheck();
    const turn = ++checkTurn;
    const mine = () => turn === checkTurn; // a newer check, or none, has taken over
    try {
      const turnstile = await loadCheck();
      if (!mine()) return;
      checkId = turnstile.render(box, {
        sitekey: SITE_KEY,
        action: CHECK_ACTION,
        theme: 'light',
        size: box.clientWidth < 300 ? 'compact' : 'flexible',
        retry: 'never', // after a failure the visitor decides, so there is no loop
        callback: token => { if (mine()) { checkToken = token; passed(); } },
        'expired-callback': () => { if (mine()) checkToken = ''; },
        'error-callback': () => { if (mine()) { removeCheck(); failed(); } return true; },
        'unsupported-callback': () => { if (mine()) { removeCheck(); failed(); } }
      });
    } catch (e) {
      if (mine()) { removeCheck(); failed(); }
    }
  }

  function removeCheck() {
    checkTurn++;
    checkToken = '';
    if (checkId !== null) { try { window.turnstile.remove(checkId); } catch (e) {} }
    checkId = null;
  }

  const checkFailedText = 'The check did not work. Please try again, or write to sales@meshteq.com.';

  function setNote(el, words, isError) {
    el.innerHTML = md(words);
    el.classList.toggle('error', !!isError);
  }

  // Gives the token to the server and gets a session. A token works once, so it is forgotten here.
  async function openSession() {
    const token = checkToken;
    checkToken = '';
    const data = await fetchWorkerJson({ type: 'start', token, lead, sessionId: sessionId || undefined });
    if (!data.sessionId) throw new Error('NO_SESSION');
    sessionId = data.sessionId;
    sessionOpen = true;
    asked = 0;
    removeCheck();
  }

  // Check in the form.
  let formCheck = 'none'; // none, shown, failed
  function startFormCheck() {
    if (formCheck === 'shown') return;
    formCheck = 'shown';
    showCheck(checkBox,
      () => { if (startWanted) handleFormSubmit(); },
      () => { formCheck = 'failed'; startWanted = false; setNote(checkNote, checkFailedText, true); });
  }

  // Check above the message box: the session has ended, the words stay on screen.
  function askCheckAgain(words) {
    recheck.classList.remove('mq-hidden');
    recheckAgain.classList.add('mq-hidden');
    setNote(recheckNote, words || 'Please confirm that you are human to continue.');
    showCheck(recheckBox, reopenSession, () => recheckFailed(checkFailedText));
    scrollToBottom();
  }

  async function reopenSession() {
    if (starting) return;
    starting = true;
    try {
      await openSession();
      const at = document.activeElement;
      hideRecheck();
      saveSession();
      if (isOpen && !awaitingConfirm && (!at || at === document.body || recheck.contains(at))) input.focus();
    } catch (err) {
      recheckFailed(failureText(err));
    } finally {
      starting = false;
    }
  }

  function recheckFailed(words) {
    removeCheck();
    setNote(recheckNote, words, true);
    recheckAgain.classList.remove('mq-hidden');
    scrollToBottom();
  }

  function hideRecheck() {
    if (recheck.classList.contains('mq-hidden')) return;
    removeCheck();
    recheck.classList.add('mq-hidden');
  }

  // ── PRE-CHAT FORM ────────────────────────────────────────
  async function handleFormSubmit() {
    if (starting || chatStarted) return;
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

    startWanted = valid && !checkToken;
    if (!valid) return;
    if (!checkToken) {
      setNote(checkNote, 'One moment, we are checking that you are human. If you see a box above, please tick it.');
      startFormCheck();
      return;
    }

    lead = {
      name:    nameVal,
      company: fCompany.value.trim() || null,
      email:   emailVal,
      phone:   fPhone.value.trim()   || null
    };

    starting = true;
    submitBtn.setAttribute('aria-disabled', 'true');
    setNote(checkNote, 'Starting the chat…');
    try {
      await openSession();
    } catch (err) {
      setNote(checkNote, failureText(err), true);
      formCheck = 'none';
      startFormCheck(); // ready for the next try, which the visitor starts
      return;
    } finally {
      starting = false;
      submitBtn.removeAttribute('aria-disabled');
    }

    chatStarted = true;
    chatEnded = false;
    chatPaused = !isOpen; // closed while the server was answering
    setNote(checkNote, '');
    showChatView();

    const first = lead.name.split(' ')[0] || 'there';
    const co = lead.company ? ` from ${lead.company}` : '';
    const greeting = `Hi ${first}${co}! 👋 Thanks for reaching out — I'm Aiden, Meshteq's virtual assistant.\n\nHow can I help you today?`;
    appendMsg('bot', greeting);
    history.push({ role: 'assistant', content: greeting });
    showFollowup();
    saveSession();
    if (isOpen) input.focus();
  }

  function showChatView() {
    prechat.classList.add('mq-hidden');
    msgs.classList.remove('mq-hidden');
    inputWrap.classList.remove('mq-hidden');
  }

  // ── CHAT ─────────────────────────────────────────────────
  // Sends: POST { sessionId, message }. The server adds the conversation and calls OpenAI.
  async function handleSend() {
    const text = input.value.trim();
    if (!text || isTyping || starting || chatEnded || chatPaused || awaitingConfirm) return;
    if (!sessionOpen) {
      if (recheck.classList.contains('mq-hidden')) askCheckAgain();
      return;
    }

    clearFollowups();
    input.value = '';
    input.style.height = 'auto';
    const shown = appendMsg('user', text);
    setLoading(true);
    showTyping();

    try {
      const data = await fetchWorkerJson({ sessionId, message: text });
      removeTyping();
      asked++;
      history.push({ role: 'user', content: text });
      if (data.reply) {
        appendMsg('bot', data.reply);
        history.push({ role: 'assistant', content: data.reply });
        showFollowup();
      }
    } catch (err) {
      removeTyping();
      const code = err.message;
      // Not accepted by the server: the words go back into the message box, ready to send again.
      const taken = err.reply ? ['AI_TROUBLE', 'TROUBLE'].includes(code) : code !== 'WORKER_UNREACHABLE';
      if (taken) {
        asked++;
        history.push({ role: 'user', content: text });
      } else {
        shown.remove();
        input.value = text;
      }
      if (code === 'SESSION_ENDED' || code === 'CHECK_NEEDED') {
        sessionOpen = false;
        if (isOpen) askCheckAgain(err.reply);
      } else {
        appendMsg('bot', failureText(err));
        showFollowup();
      }
    } finally {
      setLoading(false);
      saveSession();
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
    return w;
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
          throw new Error(res.ok ? 'INVALID_JSON' : `HTTP_${res.status}`);
        }
      }

      if (!res.ok || data.error) {
        throw Object.assign(new Error(data.error || `HTTP_${res.status}`), { reply: data.reply });
      }
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('TIMEOUT');
      if (err instanceof TypeError) throw new Error('WORKER_UNREACHABLE');
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // The server's own words when it answered, else what the visitor can do about the connection.
  function failureText(err) {
    return err.reply || networkFailureMessage(err);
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
      if (!sessionOpen) askCheckAgain();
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
  // [words](https://…) | https://… without the full stop, bracket or quote behind it | e-mail address
  const LINKS = /\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)|https?:\/\/(?:(?!&(?:quot|lt|gt);)\S)*?(?=[.,;:!?)\]*'’]*(?:\s|&(?:quot|lt|gt);|$))|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  function md(t) {
    if (!t) return '';
    // Links are put aside first, so bold and italic signs cannot get inside an address.
    const links = [];
    return String(t).replace(/\u0000/g,'')
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
      .replace(LINKS, (all, words, url) => {
        const mail = !url && !all.startsWith('http');
        links.push(`<a href="${mail ? 'mailto:' : ''}${url || all}"${mail ? '' : ' target="_blank" rel="noopener"'}>${words || all}</a>`);
        return `\u0000${links.length - 1}\u0000`;
      })
      .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
      .replace(/\*(.+?)\*/g,'<em>$1</em>')
      .replace(/\u0000(\d+)\u0000/g, (all, i) => links[i])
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
        sessionOpen,
        asked,
        history: history.slice(-20)
      }));
    } catch (e) {}
  }

  // ── UTILS ────────────────────────────────────────────────
  function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
  function fmtTime(d)    { return d.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }); }

  init();
})();
