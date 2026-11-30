// Lets the user pause the agent ("take over") between tool calls.
export class Control {
  paused = false;
  #tookOver = false;
  #resume = null;
  #resumed = Promise.resolve();
  #since = 0; // when the latest take-over began
  #held = 0; // ms the user had the browser, over the take-overs since the agent last heard

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.#tookOver = true;
    this.#since = Date.now();
    this.#resumed = new Promise((r) => (this.#resume = r));
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.#held += Date.now() - this.#since;
    this.#resume();
  }

  // Waits while paused. Once after a takeover it returns { secs } (how long the user had the browser), so the
  // caller can tell the agent; otherwise false.
  async gate() {
    await this.#resumed;
    if (!this.#tookOver) return false;
    const secs = Math.max(1, Math.round(this.#held / 1000));
    this.#tookOver = false;
    this.#held = 0;
    return { secs };
  }
}
