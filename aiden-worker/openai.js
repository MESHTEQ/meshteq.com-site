// OpenAI. The only file that talks to it. Reserve the call in the daily cap first.
// The previous model, gpt-4o-mini, stops working on 14 Jan 2027.
const OPENAI_MODEL = 'gpt-6-luna';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const TIME_LIMIT_MS = 20000;
const LONGEST_REPLY = 4000;

export const askChat = (apiKey, messages) => call(apiKey, { messages, max_completion_tokens: 450, temperature: 0.65 });
export const askSummary = (apiKey, messages) => call(apiKey, { messages, max_completion_tokens: 60, temperature: 0.3 });

// Gives the words, or '' when the model said nothing. Throws when OpenAI is down, slow or wrong.
async function call(apiKey, settings) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model: OPENAI_MODEL, reasoning_effort: 'none', ...settings }),
    signal: AbortSignal.timeout(TIME_LIMIT_MS)
  });
  if (!res.ok) throw new Error(`OPENAI_${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data?.choices)) throw new Error('OPENAI_NO_CHOICES');
  const words = data.choices[0]?.message?.content;
  return typeof words === 'string' ? words.trim().slice(0, LONGEST_REPLY) : '';
}
