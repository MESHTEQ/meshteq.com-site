// The rules of the chat: limits, sessions, daily cap, input checks.
// Pure: no Cloudflare import, no network, no storage, no clock. The time always comes in as `now` (ms).

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export const LIMITS = {
  bodyBytes: 16 * 1024,
  messageChars: 1000,
  name: 80, company: 120, email: 160, phone: 40,
  messagesPerMinute: 10,
  messagesPerDay: 60,
  sessionsPerHour: 5,
  attemptsPerMinute: 10,         // starts and summaries, so false tokens and ids cannot be tried without end
  messagesPerSession: 30,
  sessionLife: 2 * HOUR,         // questions are accepted this long after the start
  sessionKeep: 2 * HOUR,         // data is deleted this long after the last use
  tokenKeep: 10 * MINUTE,        // a token lives 5 minutes at Cloudflare
  tokenChars: 2048,
  historyTurns: 6,
  callsPerDay: 600,
  capWarning: 0.8
};

// ── Visitor address ──────────────────────────────────────────
// One home owns a whole IPv6 /64 network, so the first half of the address is the visitor.
export function addressKey(ip) {
  const text = String(ip || '').trim().toLowerCase();
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (!text.includes(':')) return text || 'unknown';
  const [head, tail] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const parts = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return parts.slice(0, 4).map(p => p.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// ── Limits per visitor ───────────────────────────────────────
// State: { message: [times], session: [times], attempt: [times] }. Only accepted uses are kept.
const VISITOR_RULES = {
  message: [[MINUTE, LIMITS.messagesPerMinute, 'LIMIT_MINUTE'], [DAY, LIMITS.messagesPerDay, 'LIMIT_DAY']],
  session: [[HOUR, LIMITS.sessionsPerHour, 'LIMIT_SESSIONS']],
  attempt: [[MINUTE, LIMITS.attemptsPerMinute, 'LIMIT_MINUTE']]
};

export function useVisitor(state, kind, now) {
  const next = pruneVisitor(state, now);
  const times = next[kind];
  for (const [span, max, code] of VISITOR_RULES[kind]) {
    if (times.filter(t => t > now - span).length >= max) return { state: next, error: code };
  }
  times.push(now);
  return { state: next, error: null };
}

// Each kind is forgotten as soon as its longest rule no longer needs it: 24 hours at most.
const spanOf = kind => Math.max(...VISITOR_RULES[kind].map(([span]) => span));

export function pruneVisitor(state, now) {
  const keep = kind => (state?.[kind] || []).filter(t => t > now - spanOf(kind));
  return { message: keep('message'), session: keep('session'), attempt: keep('attempt') };
}

// The moment nothing about this visitor is needed any more, or null when nothing is left.
export function visitorEnds(state) {
  const ends = Object.keys(VISITOR_RULES).flatMap(kind => state[kind].map(t => t + spanOf(kind)));
  return ends.length ? Math.max(...ends) : null;
}

// ── Daily cap and used tokens, one state per site ────────────
export const utcDay = now => new Date(now).toISOString().slice(0, 10);

export function reserveCall(state, now) {
  const today = utcDay(now);
  // Only a later day starts a new count, so a clock that is slightly behind cannot reset it.
  const next = state && state.day >= today ? { ...state } : { day: today, calls: 0, noted: [] };
  if (next.calls >= LIMITS.callsPerDay) return { state: next, allowed: false, note: null };
  next.calls++;
  const share = next.calls >= LIMITS.callsPerDay ? 100
    : next.calls >= LIMITS.callsPerDay * LIMITS.capWarning ? LIMITS.capWarning * 100 : 0;
  const note = share && !next.noted.includes(share) ? share : null;
  if (note) next.noted = [...next.noted, note];
  return { state: next, allowed: true, note };
}

export function useToken(state, tokenHash, now) {
  const next = Object.fromEntries(Object.entries(state || {}).filter(([, t]) => t > now - LIMITS.tokenKeep));
  if (Object.hasOwn(next, tokenHash)) return { state: next, fresh: false };
  next[tokenHash] = now;
  return { state: next, fresh: true };
}

// ── Session ──────────────────────────────────────────────────
// State: { id, lead, started, used, asked, turns: [{ id, q, a, counted }], earlier: [{ q, a }], summary, words }
// counted: the daily cap has let this question through. Only such a question can make a message to the team.
// summary: 'none' → 'sending' → 'sent' or 'failed'. Any value but 'none' closes the session for questions.
const SESSION_ID = /^[0-9a-f]{64}$/;
export const isSessionId = id => typeof id === 'string' && SESSION_ID.test(id);

export function newSession(lead, earlier, now) {
  return { lead, started: now, used: now, asked: 0, turns: [], earlier: earlier || [], summary: 'none', words: null };
}

export function takeQuestion(session, text, now) {
  if (!session || session.summary !== 'none' || now >= session.started + LIMITS.sessionLife) return { error: 'SESSION_ENDED' };
  if (session.asked >= LIMITS.messagesPerSession) return { error: 'SESSION_FULL' };
  const id = session.asked + 1;
  return { error: null, id, session: { ...session, used: now, asked: id, turns: [...session.turns, { id, q: text, a: null, counted: false }] } };
}

const changeTurn = (session, id, change) => ({ ...session, turns: session.turns.map(t => t.id === id ? { ...t, ...change } : t) });
export const countQuestion = (session, id) => changeTurn(session, id, { counted: true });
export const giveAnswer = (session, id, answer) => changeTurn(session, id, { a: answer });

export const countedTurns = session => session.turns.filter(t => t.counted);

// A question the daily cap refused was never answered: it does not make a summary.
export function dropQuestion(session, id) {
  return { ...session, turns: session.turns.filter(t => t.id !== id) };
}

// The answered turns Aiden gets to see. `before` leaves out the question that is being asked now.
export function lastTurns(session, before = Infinity) {
  const own = session.turns.filter(t => t.a && t.id < before);
  return [...session.earlier, ...own].slice(-LIMITS.historyTurns).map(({ q, a }) => ({ q, a }));
}

export function startSummary(session, now) {
  if (!session || session.summary !== 'none' || countedTurns(session).length === 0) return null;
  return { ...session, used: now, summary: 'sending' };
}

export const sessionEnds = session => session.used + LIMITS.sessionKeep;

// At clean up: a summary that never left is sent now. 'sending' this late means the object stopped halfway.
export const owesSummary = session => !!session && countedTurns(session).length > 0 && session.summary !== 'sent';

// ── Input from the browser ───────────────────────────────────
export function readMessage(value) {
  if (typeof value !== 'string') return { error: 'MESSAGE_NEEDED' };
  if (value.length > LIMITS.messageChars) return { error: 'MESSAGE_TOO_LONG' };
  const text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim();
  return /[^\s\p{Cf}]/u.test(text) ? { error: null, text } : { error: 'MESSAGE_NEEDED' }; // Cf: signs nobody can see
}

// Names keep letters, digits and a few signs. Everything that could look like a block of instructions goes.
const plain = (value, max) => (typeof value === 'string' ? value : '')
  .normalize('NFKC').slice(0, max * 4)
  .replace(/[^\p{L}\p{M}\p{N} .,'’&()\/+-]/gu, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, max).trim();

export function readLead(value) {
  const from = value && typeof value === 'object' ? value : {};
  const email = typeof from.email === 'string' ? from.email.trim() : '';
  const lead = {
    name: plain(from.name, LIMITS.name),
    company: plain(from.company, LIMITS.company),
    email,
    phone: (typeof from.phone === 'string' ? from.phone : '').replace(/[^\d+() .-]/g, '').trim().slice(0, LIMITS.phone)
  };
  const goodEmail = email.length <= LIMITS.email && /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email);
  return lead.name && goodEmail ? { error: null, lead } : { error: 'DETAILS_NEEDED' };
}

export const isToken = value => typeof value === 'string' && value.length > 0 && value.length <= LIMITS.tokenChars;

export function goodCheck(result, site) {
  return result?.success === true && result.hostname === site.hostname && result.action === site.action;
}
