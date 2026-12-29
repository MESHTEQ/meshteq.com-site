// Discord. The only file that talks to it. Visitor words are shown as plain text: no link, no format, no mention.
import { SITE } from './site.js';

const TIME_LIMIT_MS = 8000;
const QUESTION_CHARS = 300;
const FIELD_CHARS = 980;         // Discord allows 1,024 in one field

export function safeText(value, max) {
  // \p{Cf}: signs nobody can see. They can turn words around or hide a link from the lines below.
  return Array.from(String(value ?? '').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim()).slice(0, max).join('')
    .replace(/[\\*_~`|<>\[\]()#-]/g, '\\$&')
    .replace(/:(?=\/\/)/g, ':\u200B')
    .replace(/@(?=everyone|here)/gi, '@\u200B');
}

export function questionList(questions) {
  const lines = [];
  let size = 0;
  for (let i = 0; i < questions.length; i++) {
    const line = `${i + 1}. ${safeText(questions[i], QUESTION_CHARS)}${questions[i].length > QUESTION_CHARS ? '…' : ''}`;
    if (size + line.length + 1 > FIELD_CHARS) {
      const left = questions.length - i;
      lines.push(`_...${left} more question${left > 1 ? 's' : ''} not shown_`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join('\n');
}

export function sendLead(webhookUrl, { lead, questions, answers, sessionId }) {
  const gap = { name: '\u200B', value: '\u200B', inline: true };
  const field = (name, value, max) => ({ name, value: safeText(value, max) || '—', inline: true });
  return post(webhookUrl, {
    title: `🔚  Chat Summary — ${SITE.name}`,
    description: 'A visitor has completed their chat session.',
    color: 0xf0b440,
    fields: [
      field('👤  Name', lead.name, 80), field('🏢  Company', lead.company, 120), gap,
      field('📧  Email', lead.email, 160), field('📞  Phone', lead.phone, 40), gap,
      { name: `❓  Questions Asked (${questions.length})`, value: questionList(questions) || '—', inline: false },
      { name: '🤖  Aiden Answer Summary', value: safeText(answers, 450) || '—', inline: false }
    ],
    // Not the session id itself: with the id somebody could go on in this chat.
    footer: { text: `${SITE.name} · Chat · ${sessionId.slice(0, 8)}` }
  });
}

export function sendCapNote(webhookUrl, { share, calls, limit, day }) {
  return post(webhookUrl, {
    title: `⚠️  Aiden has used ${share}% of today's AI calls — ${SITE.name}`,
    description: share >= 100
      ? `${calls} of ${limit} calls on ${day} (UTC). Visitors now see sales@meshteq.com until midnight UTC.`
      : `${calls} of ${limit} calls on ${day} (UTC).`,
    color: 0xb42318
  });
}

async function post(webhookUrl, embed) {
  if (!webhookUrl) throw new Error('DISCORD_NOT_SET');
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: SITE.discordName,
      avatar_url: SITE.discordAvatar,
      allowed_mentions: { parse: [] },
      embeds: [{ ...embed, timestamp: new Date().toISOString() }]
    }),
    signal: AbortSignal.timeout(TIME_LIMIT_MS)
  });
  if (!res.ok) throw new Error(`DISCORD_${res.status}`);
}
