// "Explain back" and "Practice exam" in the expanded island's Quick actions (electron/tutor.js; the same as
// Ctrl+K → Explain it back… / Start a practice exam…). While an exam runs, its countdown is the island timer.
// Runs beside island-panel.js.
(() => {
  const explain = document.getElementById("tutor-explain-go");
  if (explain) explain.onclick = () => window.overlay.send("island:act", { action: "tutor-explain" });
  const exam = document.getElementById("tutor-exam-go");
  if (exam) exam.onclick = () => window.overlay.send("island:act", { action: "tutor-exam" });
})();
