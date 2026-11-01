// Teach by showing: the recorder inside web pages. Registered as a session preload for every
// tab (electron/recorder.js), it runs in the main frame's isolated world and stays idle until
// the main process says a recording is on. Then it reports what the user does, as plain
// descriptions Ghost-Prime can follow later: clicks (the element's role and visible label),
// text typed into a field, choices in dropdowns, ticked boxes, and Enter.
// Values of password, card, and one-time-code fields are never sent, only that one was filled.
// Only real input counts (isTrusted), so scripted events and the Vault's filling aren't recorded.
const { ipcRenderer } = require("electron");

if (window.top === window) {
  // on: a recording, or Habit autopilot capturing on an allowed site (electron/habits.js).
  let on = false, rec = false, habit = false;
  const setOn = () => { on = rec || habit; };
  ipcRenderer.invoke("recorder:state").then((v) => { rec = !!v; setOn(); }).catch(() => {});
  ipcRenderer.on("recorder:state", (_e, v) => { rec = !!v; setOn(); });
  ipcRenderer.invoke("habits:capture").then((v) => { habit = !!v; setOn(); }).catch(() => {});
  ipcRenderer.on("habits:capture", (_e, v) => { habit = !!v; setOn(); });

  const send = (step) => ipcRenderer.send("recorder:step", step);
  const clean = (s, n = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const firstLine = (s) => clean(String(s ?? "").trim().split("\n")[0], 80);

  const TEXTISH = new Set(["text", "email", "search", "tel", "url", "number", "password", "date", "datetime-local", "month", "week", "time", ""]);
  const isTextField = (el) => (el instanceof HTMLInputElement && TEXTISH.has((el.getAttribute("type") ?? "").toLowerCase()))
    || el instanceof HTMLTextAreaElement;
  const SECRET_NAME = /pass|pwd|cvv|cvc|csc|card.?num|cc-?num|security.?code|otp|one.?time|2fa|totp|\bpin\b|ssn|iban/i;
  const isSecret = (el) => el.type === "password"
    || /cc-|one-time-code|password/.test(el.autocomplete ?? "")
    || SECRET_NAME.test(`${el.name ?? ""} ${el.id ?? ""} ${el.getAttribute?.("aria-label") ?? ""} ${el.placeholder ?? ""}`)
    || /^(?:\d[ -]?){13,19}$/.test(String(el.value ?? "").trim()); // looks like a card number

  // A label's own words, without the text of a control inside it (a dropdown's options).
  const labelText = (label) => {
    if (!label) return "";
    const copy = label.cloneNode(true);
    copy.querySelectorAll("select, textarea, input, button").forEach((n) => n.remove());
    return copy.textContent;
  };

  // A field's name as the user sees it: its <label>, aria-label, placeholder, or name.
  function fieldName(el) {
    const byId = (id) => document.getElementById(id)?.innerText;
    const labelled = el.getAttribute("aria-labelledby")?.split(/\s+/).map(byId).filter(Boolean).join(" ");
    return clean(el.getAttribute("aria-label") || labelled || labelText(el.labels?.[0]) || el.placeholder
      || el.getAttribute("title") || el.name || el.id, 60);
  }

  const CLICKABLE = "a[href],button,summary,label,select,input,textarea,[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],[role=treeitem],[contenteditable=''],[contenteditable=true],[onclick]";
  const ROLE = { a: "link", button: "button", summary: "button", select: "dropdown", textarea: "text box", label: "label" };

  function describe(el) {
    const t = el.closest(CLICKABLE) ?? el;
    const tag = t.tagName.toLowerCase();
    const role = t.getAttribute("role") || ROLE[tag] || (tag === "input" ? `${t.type} button` : "element");
    const name = clean(t.getAttribute("aria-label") || t.getAttribute("title") || t.getAttribute("alt")
      || t.querySelector?.("img[alt]")?.getAttribute("alt") || firstLine(t.innerText) || t.value || t.getAttribute("name"), 80);
    return { el: t, tag, role, name, href: tag === "a" ? clean(t.href, 300) : undefined };
  }

  // A text field's value is sent once per change (Enter and the change event both flush it).
  const sent = new WeakMap();
  function flushTyping(el) {
    const value = el.isContentEditable ? el.innerText : el.value;
    if (sent.get(el) === value) return;
    sent.set(el, value);
    if (!String(value ?? "").trim() && !el.isContentEditable) return;
    send(isSecret(el) ? { kind: "type", field: fieldName(el), secret: true } : { kind: "type", field: fieldName(el), value: clean(value, 300) });
  }

  addEventListener("click", (e) => {
    if (!on || !e.isTrusted || !(e.target instanceof Element)) return;
    if (e.target.closest("gp-page-tools")) return; // the page tools' own toolbar (page-tools-preload.cjs)
    const d = describe(e.target);
    // Focusing a field, or a box or dropdown whose change is recorded on its own.
    if (d.tag === "input" && !/^(button|submit|reset|image)$/.test(d.el.type)) return;
    if (d.tag === "select" || d.tag === "textarea" || d.el.isContentEditable) return;
    if (d.tag === "label" && d.el.control && !/^(button|submit)$/.test(d.el.control.type)) return;
    send({ kind: "click", role: d.role, name: d.name, href: d.href });
  }, true);

  addEventListener("change", (e) => {
    if (!on || !e.isTrusted) return;
    const el = e.target;
    if (el instanceof HTMLSelectElement) {
      send({ kind: "select", field: fieldName(el), value: clean([...el.selectedOptions].map((o) => o.text).join(", "), 120) });
    } else if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      send({ kind: "check", field: fieldName(el) || clean(el.closest("label")?.innerText, 60), checked: el.checked });
    } else if (el instanceof HTMLInputElement && el.type === "file") {
      send({ kind: "file", field: fieldName(el) });
    } else if (isTextField(el)) {
      flushTyping(el);
    }
  }, true);

  addEventListener("keydown", (e) => {
    if (!on || !e.isTrusted || e.key !== "Enter" || e.isComposing) return;
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || !isTextField(el)) return; // Enter in a text box is a new line
    flushTyping(el);
    send({ kind: "key", key: "Enter", field: fieldName(el) });
  }, true);

  // Rich editors (mail, docs, chat boxes) have no change event: record when focus leaves them.
  addEventListener("focusout", (e) => {
    if (!on || !e.isTrusted || !(e.target instanceof HTMLElement) || !e.target.isContentEditable) return;
    const root = e.target.closest("[contenteditable]:not([contenteditable=false])") ?? e.target;
    if (root.innerText.trim()) flushTyping(root);
  }, true);
}
