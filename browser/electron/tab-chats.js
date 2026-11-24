// Sidebar chats per tab: each tab can have its own conversation with Ghost-Prime, and runs in
// different tabs go on at the same time. This file is the bookkeeping; the runs themselves are
// electron/agent-run.js (runTask, agentEvent, askUI, stopTask, syncTabChats).
//
// A slot is one tab's sidebar chat:
//   tabId          the tab it belongs to (a run that opens a tab and goes there takes its chat along: move())
//   chat           the stored conversation (electron/chats.js; the slot is its "holder"), null until used
//   sessionId      the Claude/provider session, so a follow-up in this tab continues this conversation
//   abortController  set while a run goes on in this tab
//   control        pause / take over for this tab's run (src/control.js)
//   pending        question/approval ids waiting in this tab
//   tools, session the run's browser tools and CDP session, bound to this tab (agent-run.js tabsFor)
//   run            the run's timeline (electron/rewind.js); plan: its approved plan (electron/plans.js)
//   queued         { prompt, at, go } while it waits for a free place (MAX_RUNS)
//   attention      null | "approval" | "ask" (it needs you while you look at another tab) | "done" (finished unseen)
//   via            "cli" | "voice" | null: who started the run (their events go back to them)
// The sidebar shows the active tab's slot; agent-run.js syncTabChats redraws it when the active tab changes.
import { Control } from "../src/control.js";

/** Sidebar runs going at once (each drives its own tab): no limit, unless GP_TAB_RUNS sets one (then more
 *  wait their turn, shown as "Queued"; the e2e test uses 2). */
export const MAX_RUNS = Math.max(1, Number(process.env.GP_TAB_RUNS) || Infinity);

export class TabChats {
  slots = new Map(); // tab id -> slot
  shownId = null; // the slot id the sidebar shows
  hold = 0; // > 0 while a run moves to another tab (syncTabChats waits)
  #seq = 0;

  constructor({ tabs }) {
    this.tabs = tabs;
  }

  #make(tabId) {
    return { id: `c${++this.#seq}`, tabId, chat: null, saveTimer: null, sessionId: undefined, abortController: null, control: new Control(), pending: new Map(),
      tools: null, session: null, adapter: null, run: null, plan: null, lastStep: null, queued: null, attention: null, via: null };
  }

  /** A tab's slot; made when `create` (an empty slot costs nothing and goes with its tab). */
  of(tabId, create = false) {
    let s = this.slots.get(tabId) ?? null;
    if (!s && create && tabId != null && this.tabs.tabs.has(tabId)) this.slots.set(tabId, (s = this.#make(tabId)));
    return s;
  }

  /** The slot the sidebar shows: the active tab's. */
  shown() { return this.of(this.tabs.activeId, true); }
  isShown(slot) { return !!slot && slot.tabId === this.tabs.activeId; }

  running() { return [...this.slots.values()].filter((s) => s.abortController); }
  queued() { return [...this.slots.values()].filter((s) => s.queued).sort((a, b) => a.queued.at - b.queued.at); }
  /** A run (or a queued one) belongs to this tab. */
  busy(tabId) { const s = this.slots.get(tabId); return !!(s?.abortController || s?.queued); }
  /** Has a conversation or a run: a run elsewhere may not take this tab over. */
  inUse(slot) { return !!(slot && (slot.abortController || slot.queued || slot.chat?.events.length)); }

  /**
   * Moves a slot to another tab (its run opened a tab, or switched to one). The empty slot that tab
   * had goes. False when that tab has its own chat: a run never takes over another tab's chat.
   */
  move(slot, tabId) {
    if (slot.tabId === tabId) return true;
    const there = this.slots.get(tabId);
    if (there && there !== slot && this.inUse(there)) return false;
    if (this.slots.get(slot.tabId) === slot) this.slots.delete(slot.tabId);
    slot.tabId = tabId;
    this.slots.set(tabId, slot);
    return true;
  }

  /** For the tab strip and the sidebar: what each tab's chat is doing. */
  summary() {
    const out = [];
    for (const s of this.slots.values()) {
      const state = s.queued ? "queued" : s.abortController ? (s.control.paused ? "paused" : s.pending.size ? "waiting" : "running") : null;
      if (state || s.attention) out.push({ tab: s.tabId, state, attention: s.attention });
    }
    return out;
  }
}
