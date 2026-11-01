  // Agentic helpers: what the user allowed, readable errors, "5 min ago", and JSON out of an answer.
  const caps = () => { try { return window.ghostApp && ghostApp.capabilities ? ghostApp.capabilities() : { granted: [], requested: [], status: "none" }; } catch (e) { return { granted: [], requested: [], status: "none" }; } };
  const has = (c) => (caps().granted || []).includes(c);
  const errText = (e) => String((e && e.message) || e || "Something went wrong.");
  function ago(ts) {
    if (!ts) return "never";
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return new Date(ts).toLocaleDateString([], { day: "numeric", month: "short" }) + " " + new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  // A line explaining what's missing, or "" when the app has everything it needs.
  function capsNote(needed) {
    const c = caps();
    const missing = needed.filter((x) => !(c.granted || []).includes(x));
    if (needed.includes("ai") && c.aiReady === false && !missing.length) return "No AI is set up in Ghost-Prime yet (Memory & account in the app menu, or a local model on ghost://local-ai). Everything else here still works.";
    if (!missing.length) return "";
    if (c.status === "pending") return "This app is waiting for your OK to use: " + missing.join(", ") + ". Reopen it or decide on ghost://apps.";
    return "You didn't allow " + missing.join(", ") + " for this app, so those buttons are off. You can allow it on ghost://apps.";
  }
  function showNote(el, needed) { const t = capsNote(needed); el.textContent = t; el.style.display = t ? "" : "none"; return !t; }
  // The first JSON value in an answer (agents sometimes add a sentence around it).
  function looseJson(text) {
    const s = String(text || ""), start = s.search(/[[{]/);
    if (start < 0) return null;
    for (let end = s.length; end > start; end--) { const ch = s[end - 1]; if (ch !== "]" && ch !== "}") continue; try { return JSON.parse(s.slice(start, end)); } catch (e) {} }
    return null;
  }
