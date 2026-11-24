// "Practice exam" in the expanded island's Quick actions (electron/tutor.js; the same as Ctrl+K → Start a
// practice exam…). While an exam runs, its countdown is the island timer. Runs beside island-panel.js.
(() => {
  const exam = document.getElementById("tutor-exam-go");
  if (exam) exam.onclick = () => window.overlay.send("island:act", { action: "tutor-exam" });
})();
