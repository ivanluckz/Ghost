// A shared room in a plain browser (served by the host's Ghost-Prime, electron/rooms.js): view, vote, rank, chat.
// Everything from the room is shown as text (textContent), never as HTML.
(() => {
  const rid = new URLSearchParams(location.search).get("r") || "";
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, kids = []) => { const e = document.createElement(tag); Object.assign(e, props); for (const k of kids) e.append(k); return e; };
  const time = (ts) => el("time", { textContent: new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
  const isWeb = (u) => /^https?:\/\//i.test(u || "");
  let v = -1, me = null, room = null;
  const shots = {};

  async function act(body) {
    const r = await fetch(`/api/web/act?r=${encodeURIComponent(rid)}`, { method: "POST", headers: { "content-type": "application/json", "x-gp-room": "1" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    $("state").textContent = r.ok ? "" : j.error || "That didn't work.";
  }

  function render(data) {
    room = data.room; me = data.me;
    document.title = room.title;
    $("title").textContent = room.title;
    $("goal").textContent = room.goal || "";
    if (document.activeElement !== $("name")) $("name").value = data.name;
    $("members").textContent = room.members.filter((m) => !m.left).map((m) => m.name + (m.kind === "host" ? " (host)" : "")).join(", ");
    $("state").textContent = room.closed ? "This room is closed." : "";
    for (const e of room.timeline) if (e.shot) shots[e.id] = e.shot;
    $("timeline").replaceChildren(...room.timeline.slice(-30).reverse().map((e) => {
      const li = el("li", {}, [time(e.at), document.createTextNode(e.text)]);
      if (shots[e.id]) li.append(el("img", { src: shots[e.id], alt: "The host's agent tab" }));
      return li;
    }));
    const t = data.tally;
    const ranks = room.ranks[me] || [];
    $("options").replaceChildren(...room.options.map((o) => {
      const c = t.options.find((x) => x.id === o.id) || { up: 0, down: 0 };
      const my = (room.votes[o.id] || {})[me] || 0;
      const head = el("b");
      head.append(isWeb(o.link) ? el("a", { href: o.link, target: "_blank", rel: "noreferrer", textContent: o.title }) : document.createTextNode(o.title));
      if (o.flags && o.flags.length) head.append(el("span", { className: "flag", textContent: " ⚠", title: "Looks like instructions aimed at an AI" }));
      const btn = (label, cls, fn) => { const b = el("button", { className: `btn ghost ${cls}`, textContent: label, type: "button" }); b.onclick = fn; return b; };
      const pos = ranks.indexOf(o.id);
      const btns = room.closed ? [] : [
        btn(`👍 ${c.up}`, `vote-up${my > 0 ? " on" : ""}`, () => act({ type: "vote", option: o.id, value: my > 0 ? 0 : 1 })),
        btn(`👎 ${c.down}`, `vote-down${my < 0 ? " on" : ""}`, () => act({ type: "vote", option: o.id, value: my < 0 ? 0 : -1 })),
        pos < 0 ? btn("Rank it", "rank", () => act({ type: "rank", order: [...ranks, o.id] })) : btn(`#${pos + 1} · unrank`, "rank on", () => act({ type: "rank", order: ranks.filter((x) => x !== o.id) })),
      ];
      return el("div", { className: "opt" }, [head, el("span", { className: "price", textContent: o.price || "" }), el("p", { textContent: o.notes || "" }), el("div", { className: "btns" }, btns)]);
    }));
    const w = t.ranked.winner && room.options.find((o) => o.id === t.ranked.winner);
    $("winner").textContent = w ? `Ranked-choice leader: ${w.title}` : "";
    $("proposals").replaceChildren(...room.proposals.map((p) => el("li", { textContent: `${p.title}${p.amount ? ` · ${p.amount}` : ""} (proposed by ${p.byName})` })));
    $("chat").replaceChildren(...room.chat.slice(-60).map((m) => el("li", {}, [time(m.at), el("b", { textContent: `${m.name}: ` }), document.createTextNode(m.text)])));
  }

  async function loop() {
    for (;;) {
      try {
        const r = await fetch(`/api/web/state?r=${encodeURIComponent(rid)}&since=${v}`);
        if (r.status === 401) { $("state").textContent = "You're not in this room any more."; return; }
        const data = await r.json();
        v = data.room.v;
        render(data);
        if (data.room.closed) return;
      } catch { $("state").textContent = "Can't reach the host. Trying again…"; await new Promise((res) => setTimeout(res, 3000)); }
    }
  }
  $("chat-form").onsubmit = (e) => { e.preventDefault(); const text = $("text").value.trim(); if (text) { act({ type: "chat", text }); $("text").value = ""; } };
  $("name-form").onsubmit = (e) => { e.preventDefault(); act({ type: "name", name: $("name").value }); $("name").blur(); };
  loop();
})();
