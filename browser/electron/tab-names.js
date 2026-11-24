import * as electron from "electron"; // ipcMain

// Tab names typed by the user: "Rename tab…" in a tab's menu (or the palette) puts a box over the
// tab's title; "Restore original name" puts the page's own title back. Tabs otherwise show their
// page titles. The tooltip keeps the original title.
//
// deps: { win, tabs, send }

export class TabNames {
  constructor({ win, tabs, send }) {
    Object.assign(this, { win, tabs, send });
    electron.ipcMain.on("tab:set-name", (e, { id, name } = {}) => { if (e.sender === win.webContents) this.setName(String(id), name); });
  }

  /** Extra fields for a tab in the strip's list: the name to show, and the original title for the tooltip. */
  decorate(t) {
    const tab = this.tabs.tabs.get(t.id);
    return tab?.manualName ? { title: tab.manualName, fullTitle: t.title } : {};
  }

  /** The tab's right-click menu items. */
  menuItems(id) {
    const tab = this.tabs.tabs.get(id);
    if (!tab) return [];
    return [
      { label: "Rename tab…", click: () => { this.win.webContents.focus(); this.send("tab:rename", { id, name: tab.manualName ?? tab.title }); } },
      { label: "Restore original name", enabled: !!tab.manualName, click: () => this.setName(id, "") },
    ];
  }

  /** A name typed by the user; empty puts the original back. */
  setName(id, name) {
    const tab = this.tabs.tabs.get(id);
    if (!tab) return;
    const n = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    tab.manualName = n && n !== tab.title ? n : null;
    this.tabs.notify();
  }
}
