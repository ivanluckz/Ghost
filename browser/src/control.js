// Lets the user pause the agent ("take over") between tool calls.
export class Control {
  paused = false;
  #tookOver = false;
  #resume = null;
  #resumed = Promise.resolve();

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.#tookOver = true;
    this.#resumed = new Promise((r) => (this.#resume = r));
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.#resume();
  }

  // Waits while paused. Returns true once after a takeover, so the caller can tell
  // the agent its refs may be stale.
  async gate() {
    await this.#resumed;
    const tookOver = this.#tookOver;
    this.#tookOver = false;
    return tookOver;
  }
}
