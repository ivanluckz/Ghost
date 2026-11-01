import { BrowserWindow } from "electron";

// An extension's toolbar popup (its action.default_popup page), in a small frameless window
// under the toolbar button, sized to the page like Chrome's (25×25 up to 800×600). It closes
// when it loses focus or on Esc, like Chrome's.

let current = null;

export function showExtensionPopup({ win, partition, url, anchor, theme, openTab }) {
  current?.destroy();
  const content = win.getContentBounds();
  const popup = new BrowserWindow({
    parent: win, show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, width: 320, height: 120, roundedCorners: true,
    backgroundColor: theme === "day" ? "#ffffff" : "#16161a",
    webPreferences: { partition, sandbox: true, contextIsolation: true },
  });
  current = popup;
  popup.removeMenu();
  const place = (w, h) => {
    const width = Math.max(25, Math.min(800, Math.ceil(w)));
    const height = Math.max(25, Math.min(600, Math.ceil(h)));
    // Right-aligned to the button, kept inside the window.
    const x = Math.round(Math.min(Math.max(content.x + 8, content.x + anchor.right - width), content.x + content.width - width - 8));
    const y = Math.round(content.y + anchor.bottom + 6);
    popup.setBounds({ x, y, width, height });
  };
  const measure = () => popup.isDestroyed() ? null : popup.webContents.executeJavaScript(
    "(() => { const d = document.documentElement, b = document.body; return [Math.max(d.scrollWidth, b?.scrollWidth ?? 0), Math.max(d.scrollHeight, b?.scrollHeight ?? 0)]; })()", true)
    .then(([w, h]) => !popup.isDestroyed() && place(w, h)).catch(() => {});
  popup.webContents.on("did-finish-load", async () => {
    await measure();
    if (!popup.isDestroyed()) { popup.show(); popup.focus(); }
    // Popups often draw their content a moment later.
    setTimeout(measure, 250);
    setTimeout(measure, 900);
  });
  popup.webContents.on("before-input-event", (e, input) => { if (input.type === "keyDown" && input.key === "Escape") { e.preventDefault(); popup.close(); } });
  // Links the popup opens become tabs, as in Chrome.
  popup.webContents.setWindowOpenHandler(({ url: to }) => { openTab?.(to); popup.close(); return { action: "deny" }; });
  popup.on("blur", () => { if (!popup.isDestroyed() && !popup.webContents.isDevToolsOpened()) popup.close(); });
  popup.on("closed", () => { if (current === popup) current = null; });
  place(320, 120);
  popup.loadURL(url).catch(() => { if (!popup.isDestroyed()) popup.close(); });
  return popup;
}
