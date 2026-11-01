// The phone's Drop page: what the PC sent, and a box to send text, links, photos and files back
// (electron/drop.js). The phone's token rides in an HttpOnly cookie set when it paired.
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const POST = { method: "POST", headers: { "x-gp-drop": "1" } };
  let sig = "";

  const ago = (ts) => { const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ts).toLocaleDateString(); };
  const size = (b) => (!b ? "" : b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
  const status = (text, err = false) => { $("status").textContent = text; $("status").className = `status${err ? " err" : ""}`; };

  // Copy without navigator.clipboard, which needs https (this page is plain http on your Wi-Fi).
  function copy(text, btn) {
    const ta = el("textarea", { value: text });
    ta.setAttribute("readonly", "");
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    ta.remove();
    btn.textContent = ok ? "Copied" : "Press and hold to copy";
    setTimeout(() => { btn.textContent = "Copy"; }, 1600);
  }

  function row(x) {
    const from = x.dir === "out" ? "From your PC" : `You sent${x.from ? ` from ${x.from}` : ""}`;
    const li = el("li", { className: `item ${x.dir}` }, el("p", { className: "meta", textContent: `${from} · ${ago(x.at)}` }));
    const btns = el("div", { className: "btns" });
    if (x.kind === "link" && /^https?:\/\//i.test(x.url)) {
      li.append(el("p", { className: "body" }, el("a", { className: "title", href: x.url, target: "_blank", rel: "noopener noreferrer", textContent: x.title || x.url }),
        el("span", { className: "url", textContent: x.url })));
      btns.append(el("a", { className: "btn sm", href: x.url, target: "_blank", rel: "noopener noreferrer", textContent: "Open" }));
      const b = el("button", { className: "btn sm ghost", type: "button", textContent: "Copy" }); b.onclick = () => copy(x.url, b); btns.append(b);
    } else if (x.kind === "text" || x.kind === "link") {
      const text = x.text ?? x.url ?? "";
      li.append(el("p", { className: "body", textContent: text }));
      const b = el("button", { className: "btn sm ghost", type: "button", textContent: "Copy" }); b.onclick = () => copy(text, b); btns.append(b);
    } else {
      li.append(el("p", { className: "body", textContent: `${x.name}${x.size ? ` · ${size(x.size)}` : ""}` }));
      if (x.kind === "image" && x.hasFile && /\.(png|jpe?g|gif|webp)$/i.test(x.name)) li.append(el("img", { src: `/api/file/${encodeURIComponent(x.id)}?inline=1`, alt: "", loading: "lazy" }));
      if (x.hasFile) btns.append(el("a", { className: "btn sm", href: `/api/file/${encodeURIComponent(x.id)}`, download: x.name, textContent: "Download" }));
      else btns.append(el("span", { className: "meta", textContent: "No longer on the PC" }));
    }
    li.append(btns);
    return li;
  }

  async function refresh() {
    try {
      const r = await fetch("/api/items", { cache: "no-store" });
      if (r.status === 401) { $("offline").hidden = false; $("offline").textContent = "This phone isn't paired any more. Open ghost://drop on your PC and scan the code again."; return; }
      if (!r.ok) throw new Error(String(r.status));
      const data = await r.json();
      $("offline").hidden = true;
      $("who").textContent = `${data.device} · paired with Ghost-Prime Browser`;
      const s = JSON.stringify(data.items.map((x) => [x.id, x.hasFile]));
      if (s === sig) return;
      sig = s;
      $("list").replaceChildren(...data.items.map(row));
      $("empty").hidden = data.items.length > 0;
    } catch {
      $("offline").hidden = false;
      $("offline").textContent = "Can't reach your PC. Is Drop still on, and is the phone on the same Wi-Fi?";
    }
  }

  // One file at a time, with progress (XHR reports upload progress; fetch doesn't).
  const upload = (file, i, n) => new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/upload?name=${encodeURIComponent(file.name || "photo")}`);
    x.setRequestHeader("x-gp-drop", "1");
    x.upload.onprogress = (e) => { if (e.lengthComputable) status(`Sending ${n > 1 ? `${i + 1} of ${n}: ` : ""}${file.name} · ${Math.round((e.loaded / e.total) * 100)}%`); };
    x.onload = () => { let msg = ""; try { msg = JSON.parse(x.responseText).error ?? ""; } catch {} resolve(x.status === 200 ? null : msg || `Error ${x.status}`); };
    x.onerror = () => resolve("Can't reach your PC.");
    x.send(file);
  });

  $("files").onchange = async () => {
    const files = [...$("files").files];
    $("files").value = "";
    let failed = null;
    for (const [i, f] of files.entries()) { const err = await upload(f, i, files.length); if (err) { failed = `${f.name}: ${err}`; break; } }
    status(failed ?? `Sent ${files.length === 1 ? files[0].name : `${files.length} files`} to your PC.`, !!failed);
    refresh();
  };

  $("compose").onsubmit = async (e) => {
    e.preventDefault();
    const text = $("text").value.trim();
    if (!text) return;
    status("Sending…");
    try {
      const r = await fetch("/api/send", { ...POST, headers: { ...POST.headers, "content-type": "application/json" }, body: JSON.stringify({ text }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
      $("text").value = "";
      status("Sent to your PC.");
      refresh();
    } catch (err) { status(err.message === "Failed to fetch" ? "Can't reach your PC." : err.message, true); }
  };

  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 3000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
})();
