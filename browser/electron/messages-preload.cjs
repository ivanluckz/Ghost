// Messages in the island: a session preload for every tab and web panel (electron/messages.js).
// On a messaging app you've turned on (Discord, Gmail, Instagram), it takes over the page's
// Notification before the page's own scripts run, so a new message goes to the island (and only
// to Windows if you ask for that) instead of a toast. The page keeps a working Notification:
// later the island can "click" one, which opens that conversation, exactly as clicking the toast
// would. On every other site nothing changes.
const { ipcRenderer, webFrame } = require("electron");

const app = window.top === window ? (() => { try { return ipcRenderer.sendSync("messages:app"); } catch { return null; } })() : null;

if (app) {
  // The page's world: a Notification that reports instead of showing, and answers clicks.
  webFrame.executeJavaScript(`(() => {
    if (window.__gpMessages) return;
    const Native = window.Notification;
    const live = new Map();
    let n = 0;
    const abs = (u) => { try { return u ? new URL(u, location.href).href : ""; } catch { return ""; } };
    class GPNotification extends EventTarget {
      constructor(title, options = {}) {
        super();
        Object.assign(this, { title: String(title ?? ""), body: String(options.body ?? ""), icon: abs(options.icon), tag: String(options.tag ?? ""),
          data: options.data ?? null, onclick: null, onclose: null, onshow: null, onerror: null });
        const id = "m" + Date.now().toString(36) + (++n);
        Object.defineProperty(this, "__gpId", { value: id });
        live.set(id, this);
        if (live.size > 60) live.delete(live.keys().next().value);
        window.postMessage({ __gpNotification: { id, title: this.title, body: this.body, icon: this.icon, tag: this.tag } }, "*");
        setTimeout(() => { const e = new Event("show"); this.dispatchEvent(e); this.onshow?.call(this, e); });
      }
      close() { if (live.delete(this.__gpId)) { const e = new Event("close"); this.dispatchEvent(e); this.onclose?.call(this, e); } }
      static get permission() { return Native ? Native.permission : "granted"; }
      static requestPermission(cb) { return Native ? Native.requestPermission(cb) : Promise.resolve("granted"); }
      static get maxActions() { return 0; }
    }
    window.Notification = GPNotification;
    window.addEventListener("message", (e) => {
      const id = e.source === window && e.data && e.data.__gpNotificationClick;
      const nt = id && live.get(id);
      if (!nt) return;
      const ev = new Event("click", { cancelable: true });
      nt.dispatchEvent(ev);
      if (nt.onclick) nt.onclick.call(nt, ev);
    });
    Object.defineProperty(window, "__gpMessages", { value: true });
  })()`).catch(() => {});

  // This world: pass new ones to the main process, and clicks back to the page.
  window.addEventListener("message", (e) => {
    const m = e.source === window && e.data && e.data.__gpNotification;
    if (!m || typeof m.id !== "string") return;
    ipcRenderer.send("messages:notify", { id: m.id.slice(0, 40), title: String(m.title).slice(0, 300), body: String(m.body).slice(0, 2000),
      icon: String(m.icon).slice(0, 2000), tag: String(m.tag).slice(0, 200) });
  });
  ipcRenderer.on("messages:click", (_e, id) => window.postMessage({ __gpNotificationClick: id }, "*"));
}
