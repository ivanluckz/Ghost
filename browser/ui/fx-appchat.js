// The sidebar's "Ghost-Prime PC app" chat mode (app menu → Sidebar chat). The browser's own
// chat (#log) is hidden and this shows the PC app's conversation instead, mirrored over the
// link (electron/main.js startAppChat); what you send goes to the app (main routes agent:send).
(() => {
  const ipc = window.api;
  const log = document.getElementById("log");
  if (!log) return;
  const box = document.createElement("div");
  box.id = "appchat";
  box.className = "gp-sb-scroll gp-appchat";
  box.setAttribute("aria-live", "polite");
  log.after(box);
  const status = document.getElementById("sb-status");
  let on = false;
  let ownStatus = "";
  let shown = "";

  const note = (text, err) => {
    const p = document.createElement("div");
    p.className = err ? "gp-note-err gp-appchat-note" : "gp-appchat-note";
    p.textContent = text;
    return p;
  };

  // Plain text with line breaks; links become links (no HTML from the app is ever inserted).
  function body(text) {
    const div = document.createElement("div");
    for (const [i, line] of String(text).split("\n").entries()) {
      if (i) div.append(document.createElement("br"));
      let last = 0;
      for (const m of line.matchAll(/https?:\/\/[^\s<>()]+[^\s<>().,!?:;'"]/g)) {
        div.append(line.slice(last, m.index));
        const a = document.createElement("a");
        a.href = m[0];
        a.textContent = m[0];
        a.target = "_blank";
        div.append(a);
        last = m.index + m[0].length;
      }
      div.append(line.slice(last));
    }
    return div;
  }

  function render(state) {
    if (!on) return;
    const sig = JSON.stringify(state);
    if (sig === shown) return;
    shown = sig;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.replaceChildren();
    if (!state.connected) {
      status.textContent = "PC app · not connected";
      box.append(note(state.error === "token"
        ? "The Ghost-Prime PC app refused the connection: its bridge token doesn't match."
        : "Waiting for the Ghost-Prime PC app. Start it on this computer and this chat will show its conversation."));
      return;
    }
    status.textContent = "PC app · connected";
    if (!state.mirroring) box.append(note("The PC app's chat mirror is off. Turn on \"Mirror chat\" in the app to see its replies here; what you send still goes to the app."));
    const msgs = (state.messages ?? []).filter((m) => m?.content);
    if (!msgs.length && state.mirroring) box.append(note("No messages yet. What you type here runs in the Ghost-Prime PC app."));
    for (const m of msgs) {
      const el = m.role === "user" ? document.createElement("div") : body(m.content);
      if (m.role === "user") { el.className = "gp-msg-user"; el.textContent = m.content; }
      else el.className = m.role === "system" ? "gp-appchat-note" : "gp-msg-agent";
      box.append(el);
    }
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  ipc.on("appchat:mode", ({ on: next }) => {
    if (next && !on) ownStatus = status.textContent;
    on = !!next;
    document.body.classList.toggle("is-appchat", on);
    if (on) { shown = ""; render({ connected: false, error: "offline" }); }
    else if (ownStatus) status.textContent = ownStatus;
  });
  ipc.on("appchat:state", render);
  ipc.on("appchat:note", ({ error }) => { if (on) box.append(note(error, true)); box.scrollTop = box.scrollHeight; });
})();
