// The exact counters. Each class is one Durable Object: Cloudflare runs one copy, so two requests cannot race.
// The storage calls are synchronous: between reading and writing nothing else can run.
import { DurableObject } from 'cloudflare:workers';
import { LIMITS, useVisitor, pruneVisitor, visitorEnds, reserveCall, useToken } from './guard-rules.js';
import { sendCapNote } from './discord.js';
import { forLog } from './texts.js';

// One object per visitor address. Its name is a keyed hash: the address itself is stored nowhere.
export class VisitorLimits extends DurableObject {
  // Gives null when allowed, or the code of the limit.
  async use(kind) {
    const { state, error } = useVisitor(this.ctx.storage.kv.get('uses'), kind, Date.now());
    if (!error) {
      this.ctx.storage.kv.put('uses', state);
      await this.ctx.storage.setAlarm(visitorEnds(state));
    }
    return error;
  }

  async alarm() {
    const ends = visitorEnds(pruneVisitor(this.ctx.storage.kv.get('uses'), Date.now()));
    if (ends) await this.ctx.storage.setAlarm(ends);
    else await this.ctx.storage.deleteAll();
  }
}

// One object per website: the daily cap of paid calls and the human checks that were already used.
export class SiteBudget extends DurableObject {
  // True when one paid call may be made. It is counted here, before the call.
  async reserveCall() {
    const { state, allowed, note } = reserveCall(this.ctx.storage.kv.get('calls'), Date.now());
    this.ctx.storage.kv.put('calls', state);
    if (note) {
      this.ctx.waitUntil(
        sendCapNote(this.env.DISCORD_WEBHOOK_URL, { share: note, calls: state.calls, limit: LIMITS.callsPerDay, day: state.day })
          .catch(err => console.error('cap note failed:', forLog(err)))
      );
    }
    return allowed;
  }

  // True the first time only.
  async useToken(tokenHash) {
    const { state, fresh } = useToken(this.ctx.storage.kv.get('tokens'), tokenHash, Date.now());
    if (fresh) this.ctx.storage.kv.put('tokens', state);
    return fresh;
  }
}
