// Cloudflare Turnstile: is this visitor a human, on our site, in our chat form?
import { goodCheck } from './guard-rules.js';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIME_LIMIT_MS = 8000;

// False for every doubt: wrong answer, no answer, too slow.
export async function isHuman({ secret, token, ip, site }) {
  if (!secret || !token) return false;
  try {
    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.set('remoteip', ip);
    const res = await fetch(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(TIME_LIMIT_MS) });
    const result = await res.json();
    if (goodCheck(result, site)) return true;
    console.warn('human check refused:', result?.success === true ? 'other site or action' : String(result?.['error-codes'] || 'no reason').slice(0, 100));
  } catch (err) {
    console.error('human check not reached:', err?.name);
  }
  return false;
}
