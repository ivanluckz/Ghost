  // Runs an agent task and resolves with the finished job; onUpdate(job) on every change.
  async function runTask(task, opts, onUpdate) {
    const { jobId } = await ghostApp.agent(task, opts || {});
    return new Promise((resolve) => {
      let done = false, timer = null;
      const finish = (j) => { if (done) return; done = true; off(); clearInterval(timer); resolve(j); };
      const seen = (j) => { if (!j || j.id !== jobId) return; if (onUpdate) onUpdate(j); if (["done", "error", "stopped"].includes(j.status)) finish(j); };
      const off = ghostApp.onJob(seen);
      timer = setInterval(() => ghostApp.job(jobId).then(seen, () => {}), 4000);
    });
  }
  const jobLine = (j) => ({ queued: "Waiting to start…", running: "Working" + (j.steps ? " · step " + j.steps : "") + "…", waiting: "Needs you in the Tasks drawer: " + ((j.pending && (j.pending.action || j.pending.question)) || ""), done: "Done", error: "Couldn't finish: " + (j.error || ""), stopped: "Stopped" })[j.status] || j.status;
