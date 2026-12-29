// One chat. The object keeps the lead, the questions and the answers; the browser only has its secret id.
import { DurableObject } from 'cloudflare:workers';
import {
  newSession, takeQuestion, countQuestion, giveAnswer, dropQuestion, countedTurns, lastTurns, startSummary, sessionEnds, owesSummary
} from './guard-rules.js';
import { chatMessages, summaryMessages } from './prompt.js';
import { askChat, askSummary } from './openai.js';
import { sendLead } from './discord.js';
import { NO_ANSWER, NO_SUMMARY, PLAIN_SUMMARY, forLog } from './texts.js';
import { SITE } from './site.js';

export class ChatSession extends DurableObject {
  async open(id, lead, earlierTurns) {
    if (this.read()) throw new Error('SESSION_EXISTS');
    await this.use({ ...newSession(lead, earlierTurns, Date.now()), id });
  }

  // For a chat that goes on after its summary: the new session gets the last turns from here, not from the browser.
  async recent() {
    const session = this.read();
    return session ? lastTurns(session) : [];
  }

  // Gives { reply } or { error }.
  async ask(text) {
    const taken = takeQuestion(this.read(), text, Date.now());
    if (taken.error) return { error: taken.error };
    await this.use(taken.session);

    if (!await this.reserveCall()) {
      this.change(session => dropQuestion(session, taken.id));
      return { error: 'DAILY_CAP' };
    }
    this.change(session => countQuestion(session, taken.id));
    try {
      const messages = chatMessages(taken.session.lead, lastTurns(taken.session, taken.id), text);
      const reply = await askChat(this.env.OPENAI_API_KEY, messages) || NO_ANSWER;
      this.change(session => giveAnswer(session, taken.id, reply));
      return { reply };
    } catch (err) {
      console.error('chat answer failed:', forLog(err));
      return { error: 'AI_TROUBLE' };
    }
  }

  // Once per session. A second call, or a chat without a question, does nothing.
  async summary() {
    const session = startSummary(this.read(), Date.now());
    if (!session) return;
    await this.use(session);
    await this.send();
  }

  // Two hours after the last use: send what was never sent, then forget everything.
  async alarm() {
    const session = this.read();
    if (session && Date.now() < sessionEnds(session)) {
      await this.ctx.storage.setAlarm(sessionEnds(session));
      return;
    }
    if (owesSummary(session)) {
      // Closed first, so a summary asked for in this moment cannot send a second message.
      this.change(session => ({ ...session, summary: 'sending' }));
      await this.send();
    }
    await this.ctx.storage.deleteAll();
  }

  async send() {
    const words = this.read().words || await this.writeSummary();
    this.change(session => ({ ...session, words }));
    const session = this.read();
    let summary = 'sent';
    try {
      await sendLead(this.env.DISCORD_WEBHOOK_URL, { lead: session.lead, questions: countedTurns(session).map(t => t.q), answers: words, sessionId: session.id });
    } catch (err) {
      console.error('chat summary not sent:', forLog(err));
      summary = 'failed';
    }
    this.change(session => ({ ...session, summary }));
  }

  async writeSummary() {
    const answers = this.read().turns.map(t => t.a).filter(Boolean);
    if (!answers.length) return NO_SUMMARY;
    try {
      if (await this.reserveCall()) return await askSummary(this.env.OPENAI_API_KEY, summaryMessages(answers)) || PLAIN_SUMMARY;
    } catch (err) {
      console.error('summary words failed:', forLog(err));
    }
    return PLAIN_SUMMARY;
  }

  reserveCall() { return this.env.BUDGET.getByName(SITE.name).reserveCall(); }

  // ── Storage ──
  read() { return this.ctx.storage.kv.get('chat'); }

  // The visitor did something: keep the chat, and clean up two hours from now.
  async use(session) {
    this.ctx.storage.kv.put('chat', session);
    await this.ctx.storage.setAlarm(sessionEnds(session));
  }

  // Changes what is stored now, not a copy from before a network call.
  change(how) {
    const session = this.read();
    if (session) this.ctx.storage.kv.put('chat', how(session));
  }
}
