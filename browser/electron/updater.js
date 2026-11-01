import { app } from "electron";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

/**
 * Notices when `npm run build` installed a newer build than the one running.
 * scripts/install-launcher.js (Linux) and install-windows.js copy each build to
 * <data>/<exe>/versions/<stamp> and point the `current` link (a junction on Windows) at it. This compares that link with the folder this process was
 * started from, and emits "ready" once when they differ. restart() starts the new build (the
 * session is saved first by the caller, so tabs come back).
 *
 * Only active in an installed build: running from source (npm run app) has nothing to update.
 */
const CHECK_MS = 5000;

export class Updater extends EventEmitter {
  ready = false;

  constructor() {
    super();
    // Started through `current` (the Windows shortcuts do), execPath keeps the link's path.
    let dir = path.dirname(process.execPath);
    try { dir = fs.realpathSync(dir); } catch {}
    const versions = path.dirname(dir);
    this.active = app.isPackaged && path.basename(versions) === "versions";
    if (!this.active) return;
    this.dir = dir;
    this.current = path.join(path.dirname(versions), "current");
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref?.();
  }

  check() {
    if (this.ready) return;
    let target;
    try { target = fs.realpathSync(this.current); } catch { return; }
    if (target === fs.realpathSync(this.dir)) return;
    if (!fs.existsSync(path.join(target, path.basename(process.execPath)))) return; // mid-copy
    this.ready = true;
    this.next = path.join(target, path.basename(process.execPath));
    console.log(`[update] ${path.basename(target)} installed; restart to use it`);
    this.emit("ready", { version: path.basename(target) });
  }

  restart() {
    if (!this.ready) return;
    // No links (they'd reopen); --gp-relaunch lets the new build wait for this one's lock (mini-window.js).
    const args = process.argv.slice(1).filter((a) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(a) && a !== "--gp-relaunch");
    app.relaunch({ execPath: this.next, args: [...args, "--gp-relaunch"] });
    app.exit(0);
  }
}
