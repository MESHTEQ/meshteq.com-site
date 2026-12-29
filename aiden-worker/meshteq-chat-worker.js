// ============================================================
// meshteq-chat: the server behind Aiden on meshteq.com. Version 3.
// This file: entry and routing only. The order of the checks is the protection:
//   origin → size → limits per visitor → human check → session → daily cap → OpenAI
//
// Requests (POST, JSON):
//   { type: 'start', token, lead, sessionId? }  → { sessionId }   the server makes the id
//   { sessionId, message }                      → { reply }
//   { type: 'summary', sessionId }              → { ok: true }    one Discord message per session
// Refusals: { error: CODE, reply: words for the visitor }
//
// Secrets: OPENAI_API_KEY, DISCORD_WEBHOOK_URL, TURNSTILE_SECRET_KEY
// ============================================================
import { SITE } from './site.js';
import { LIMITS, addressKey, isSessionId, isToken, readLead, readMessage } from './guard-rules.js';
import { isHuman } from './human-check.js';
import { refusal } from './texts.js';

export { VisitorLimits, SiteBudget } from './guard.js';
export { ChatSession } from './chat-session.js';

const VERSION = '3';

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'GET' && new URL(request.url).pathname === '/health') return json(200, health(env));

    const origin = request.headers.get('Origin') || '';
    if (!SITE.origins.includes(origin)) return json(403, { error: 'FORBIDDEN' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: headersFor(origin) });
    if (request.method !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' }, origin);

    let answer;
    try {
      answer = await route(request, env, ctx);
    } catch (err) {
      console.error('request failed:', err?.name, err?.message);
      answer = { error: 'TROUBLE' };
    }
    if (answer.error) {
      const { status, body } = refusal(answer.error);
      return json(status, body, origin);
    }
    return json(200, answer, origin);
  }
};

async function route(request, env, ctx) {
  const { body, error } = await readBody(request);
  if (error) return { error };
  // Without the human check nothing may start.
  if (!env.TURNSTILE_SECRET_KEY || !env.OPENAI_API_KEY) return { error: 'NOT_READY' };

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const visitor = env.VISITORS.getByName(await keyedHash(env, `address|${addressKey(ip)}`));
  // A visitor who leaves must not stop work that has begun.
  const finish = work => { ctx.waitUntil(work.catch(() => {})); return work; };

  if (body.type === 'start') return finish(start(body, env, visitor, ip));
  if (body.type === 'summary') return finish(summary(body, env, visitor));
  if (body.type === undefined || body.type === 'chat') return finish(chat(body, env, visitor));
  return { error: 'BAD_REQUEST' };
}

async function start(body, env, visitor, ip) {
  const { lead, error } = readLead(body.lead);
  if (error) return { error };
  if (!isToken(body.token)) return { error: 'CHECK_NEEDED' };

  const tooMany = await visitor.use('attempt');
  if (tooMany) return { error: tooMany };
  if (!await isHuman({ secret: env.TURNSTILE_SECRET_KEY, token: body.token, ip, site: SITE })) return { error: 'CHECK_FAILED' };
  // Cloudflare accepts a token once. We keep our own list too, so this does not depend on somebody else.
  if (!await env.BUDGET.getByName(SITE.name).useToken(await keyedHash(env, `token|${body.token}`))) return { error: 'CHECK_FAILED' };
  const tooManyChats = await visitor.use('session');
  if (tooManyChats) return { error: tooManyChats };

  const earlier = isSessionId(body.sessionId) ? await env.SESSIONS.getByName(body.sessionId).recent() : [];
  const sessionId = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await env.SESSIONS.getByName(sessionId).open(sessionId, lead, earlier);
  return { sessionId };
}

async function chat(body, env, visitor) {
  // A page from before version 3 sends its own history and an id made in the browser.
  if (!isSessionId(body.sessionId)) return { error: 'history' in body ? 'OLD_PAGE' : 'CHECK_NEEDED' };
  const message = readMessage(body.message);
  if (message.error) return { error: message.error };
  const tooMany = await visitor.use('message');
  if (tooMany) return { error: tooMany };
  return env.SESSIONS.getByName(body.sessionId).ask(message.text);
}

async function summary(body, env, visitor) {
  if (!isSessionId(body.sessionId)) return { ok: true };
  const tooMany = await visitor.use('attempt');
  if (tooMany) return { error: tooMany };
  await env.SESSIONS.getByName(body.sessionId).summary();
  return { ok: true };
}

function health(env) {
  return {
    ok: true,
    version: VERSION,
    secrets: { openai: !!env.OPENAI_API_KEY, discord: !!env.DISCORD_WEBHOOK_URL, turnstile: !!env.TURNSTILE_SECRET_KEY }
  };
}

// Reads at most the allowed size, whatever the request says about its length.
async function readBody(request) {
  if (Number(request.headers.get('Content-Length')) > LIMITS.bodyBytes) return { error: 'TOO_LARGE' };
  const parts = [];
  let size = 0;
  if (request.body) {
    for await (const part of request.body) {
      size += part.byteLength;
      if (size > LIMITS.bodyBytes) return { error: 'TOO_LARGE' };
      parts.push(part);
    }
  }
  try {
    const body = JSON.parse(await new Blob(parts).text());
    if (body && typeof body === 'object' && !Array.isArray(body)) return { body };
  } catch {}
  return { error: 'BAD_REQUEST' };
}

async function keyedHash(env, text) {
  const words = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', words.encode(env.TURNSTILE_SECRET_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, words.encode(text))));
}

function toHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function headersFor(origin) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin' };
  if (origin) Object.assign(headers, {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
  });
  return headers;
}

function json(status, body, origin) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headersFor(origin) } });
}
