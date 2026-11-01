// Meeting notes in the expanded island (electron/meetings.js islandState): the "Take notes" tile in
// Quick actions for a tab that's in a call (only ever on a click, and the first time only after the
// note about consent), and in Live the call, the red "Notes on" card with Stop while it listens, and
// "Notes ready" after. Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const box = $("meet");
  if (!box) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const chip = (text, onclick, extra = {}) => el("button", { className: "ip-chip", type: "button", textContent: text, onclick, ...extra });
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`; };
  let last = null, sig = "", explain = false, mic = null, tick = 0;
  const size = () => window.ipSize?.(); // island-panel.js
  // The "Take notes" tile in Quick actions (island-panel.html): live only while a tab is in a call.
  const take = $("meet-take");
  const IDLE = "Take notes on a call: open Meet, Zoom or Teams in a tab first";
  function paintTile(d) {
    const o = d?.offer;
    take.disabled = !o || !!d.rec;
    take.setAttribute("aria-pressed", String(!!d?.rec));
    take.querySelector("span").textContent = d?.rec ? "Notes on" : "Take notes";
    take.title = d?.rec ? "Ghost-Prime is taking notes; stop them in Live" : !o ? IDLE : !d.transcriber ? "Notes need an OpenAI or Gemini key to transcribe the call" : `Take notes on this ${o.app} call`;
    take.onclick = () => {
      if (!o || d.rec) return;
      if (!d.transcriber) return act("meet-keys");
      if (!d.consented) { explain = true; render(last); size(); return; }
      act("meet-start", { tabId: o.tabId, mic });
    };
  }

  function render(d) {
    last = d;
    paintTile(d);
    if (!d) { clearInterval(tick); box.hidden = true; explain = false; sig = ""; return; }
    box.hidden = false;
    mic ??= !!d.mic;
    const s = JSON.stringify([d.offer?.tabId, d.rec?.id, d.rec?.micOn, d.rec?.lines, d.rec?.error, d.working, d.done?.id, d.transcriber, d.consented, explain, mic]);
    if (s === sig) return;
    sig = s;
    clearInterval(tick);
    const kids = [];
    if (d.rec) {
      const r = d.rec;
      const time = el("b", { id: "meet-time", className: "ip-meet-time", textContent: clock(Date.now() - r.started) });
      tick = setInterval(() => { time.textContent = clock(Date.now() - r.started); }, 1000);
      kids.push(el("div", { className: "ip-meet-head" },
        el("span", { className: "ip-meet-dot", ariaHidden: "true" }),
        el("p", { className: "ip-head", textContent: `Notes on · ${r.app}` }), time),
        el("p", { className: "ip-meet-line", textContent: r.error ? r.error : r.last ? `“…${r.last}”` : "Listening. The transcript fills in as you talk." }),
        el("p", { className: "ip-meet-sub", textContent: [r.mic ? (r.micOn ? "Your microphone too" : `Microphone off${r.micError ? ` (${r.micError})` : ""}`) : "This tab's sound only", "Ghost-Prime posts nothing in the meeting"].join(" · ") }),
        el("div", { className: "ip-meet-btns" },
          chip("Stop notes", () => act("meet-stop"), { id: "meet-stop", className: "ip-chip ip-meet-stop" }),
          chip("Live transcript", () => act("meet-open", r.id), { id: "meet-open" }),
          chip("Go to the call", () => act("meet-tab"))));
    } else if (d.offer) {
      const o = d.offer;
      kids.push(el("div", { className: "ip-meet-head" }, el("p", { className: "ip-head", textContent: `In a call · ${o.app}` })));
      if (!d.transcriber) {
        kids.push(el("p", { className: "ip-meet-line", textContent: "Notes need an OpenAI or Gemini key to transcribe the call. Claude can't transcribe audio." }),
          el("div", { className: "ip-meet-btns" }, chip("Add a key", () => act("meet-keys"), { id: "meet-keys" })));
      } else if (explain) {
        // "Take notes" (the Quick actions tile) the first time: the note about consent comes first.
        const micBox = el("input", { type: "checkbox", id: "meet-mic", checked: mic, onchange: (e) => { mic = e.target.checked; } });
        kids.push(el("div", { id: "meet-explain", className: "ip-meet-explain" },
          el("p", { textContent: "Recording others may require their consent where you live. Tell participants you're taking notes." }),
          el("p", { className: "ip-meet-sub", textContent: `Ghost-Prime posts nothing in the meeting. A red “Notes on” light shows on the island and the tab while it listens, and you can stop anytime. Audio goes to ${d.transcriber} to be transcribed, then is deleted.` }),
          el("label", { className: "ip-meet-mic" }, micBox, " Include my microphone"),
          el("div", { className: "ip-meet-btns" },
            chip("Cancel", () => { explain = false; render(last); size(); }),
            chip("I'll tell them — start", () => { explain = false; act("meet-start", { tabId: o.tabId, mic, ack: true }); }, { id: "meet-confirm", className: "ip-chip ip-meet-go" }))));
      } else if (!d.consented) {
        kids.push(el("p", { className: "ip-meet-sub", textContent: "Take notes from Quick actions. Nothing records until you start." }));
      } else {
        const micBox = el("input", { type: "checkbox", id: "meet-mic", checked: mic, onchange: (e) => { mic = e.target.checked; } });
        kids.push(el("label", { className: "ip-meet-mic" }, micBox, " Notes include my microphone too"),
          el("p", { className: "ip-meet-sub", textContent: "Take notes from Quick actions. Tell participants you're taking notes." }));
      }
    }
    if (!d.rec && d.working) {
      kids.push(el("div", { className: "ip-meet-head" }, el("p", { className: "ip-head", textContent: d.working.status === "summarizing" ? "Writing the notes…" : "Transcribing…" }),
        chip("Open", () => act("meet-open", d.working.id), { id: "meet-working" })));
    } else if (!d.rec && d.done) {
      kids.push(el("div", { className: "ip-meet-head" }, el("p", { className: "ip-head", textContent: "Notes ready" }),
        el("span", { className: "ip-meet-title", textContent: d.done.title }),
        chip("Open", () => act("meet-open", d.done.id), { id: "meet-done" })));
    }
    box.replaceChildren(...kids);
  }

  ov.on("island:state", (s) => {
    render(s?.meetings);
    if (s?.meetings) $("quiet").hidden = true;
  });
  // Opened from "In a call" popping in the pill: straight to the offer.
  ov.on("island:focus-message", (id) => { if (String(id).startsWith("meet:")) { sig = ""; render(last); } });
})();
