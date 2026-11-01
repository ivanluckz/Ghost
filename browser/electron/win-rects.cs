// Ghost-Prime desktop pet helper: where the other windows are, so the ghost can sit on their title bars,
// and whether the foreground window fills its monitor (a fullscreen game or video), so it can hide.
// electron/ghost-pet.js compiles this once with the .NET Framework's own csc.exe (part of Windows) into
// <userData>/bin/ and runs it as a child:   win-rects.exe <intervalMs>
// (Compiled rather than run through PowerShell's Add-Type: Windows' script scanning stops those.)
//
// Every interval it prints ONE line of JSON, in physical pixels (the process is per-monitor DPI aware):
//   {"fg":{"x":0,"y":0,"w":1920,"h":1080,"full":true,"shell":false},"wins":[[x,y,w,h,maximized],…]}
// wins: visible, non-minimized, non-cloaked top-level app windows with a title, top of the z-order first
// (tool windows like Ghost-Prime's own overlays are left out), at most 24. Titles and contents are never read.
// Exits when stdin closes (Ghost-Prime quit), or on any write error.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class GpWinRects {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc fn, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetInt(IntPtr h, int attr, out int v, int size);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

  const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
  const int WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000, WS_CHILD = 0x40000000;
  const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;

  static string ClassOf(IntPtr h) { var sb = new StringBuilder(64); GetClassName(h, sb, 64); return sb.ToString(); }
  static RECT Bounds(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
    return r;
  }
  static bool Cloaked(IntPtr h) { int v; return DwmGetInt(h, DWMWA_CLOAKED, out v, 4) == 0 && v != 0; }
  static bool IsShell(IntPtr h) {
    if (h == IntPtr.Zero || h == GetShellWindow()) return true;
    string c = ClassOf(h);
    return c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd";
  }

  public static void Main(string[] args) {
    int every = 1500;
    if (args.Length > 0) int.TryParse(args[0], out every);
    every = Math.Max(250, Math.Min(10000, every));
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // per-monitor v2: real pixels
    var reader = new Thread(() => { try { while (Console.In.ReadLine() != null) { } } catch { } Environment.Exit(0); });
    reader.IsBackground = true; reader.Start();
    var outp = Console.Out;
    while (true) {
      try {
        var sb = new StringBuilder(1024);
        IntPtr fg = GetForegroundWindow();
        if (fg != IntPtr.Zero) { IntPtr root = GetAncestor(fg, 2); if (root != IntPtr.Zero) fg = root; }
        bool shell = IsShell(fg), full = false;
        RECT f = new RECT();
        if (fg != IntPtr.Zero) {
          GetWindowRect(fg, out f); // the full rect: a borderless fullscreen window covers the monitor exactly
          var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
          if (!shell && GetMonitorInfo(MonitorFromWindow(fg, 2), ref mi))
            full = f.L <= mi.rcMonitor.L && f.T <= mi.rcMonitor.T && f.R >= mi.rcMonitor.R && f.B >= mi.rcMonitor.B
              && (!IsZoomed(fg) || (GetWindowLong(fg, GWL_STYLE) & 0x00C00000) != 0x00C00000); // a maximized window with a title bar (auto-hide taskbar) isn't fullscreen
        }
        sb.Append("{\"fg\":{\"x\":").Append(f.L).Append(",\"y\":").Append(f.T).Append(",\"w\":").Append(f.R - f.L).Append(",\"h\":").Append(f.B - f.T)
          .Append(",\"full\":").Append(full ? "true" : "false").Append(",\"shell\":").Append(shell ? "true" : "false").Append("},\"wins\":[");
        int n = 0;
        EnumWindows((h, l) => {
          if (n >= 24) return false;
          if (!IsWindowVisible(h) || IsIconic(h) || Cloaked(h)) return true;
          int ex = GetWindowLong(h, GWL_EXSTYLE), style = GetWindowLong(h, GWL_STYLE);
          if ((ex & WS_EX_TOOLWINDOW) != 0 || (ex & WS_EX_NOACTIVATE) != 0 || (style & WS_CHILD) != 0) return true;
          if (GetWindowTextLength(h) == 0 || IsShell(h)) return true;
          RECT r = Bounds(h);
          if (r.R - r.L < 120 || r.B - r.T < 60) return true;
          if (n > 0) sb.Append(',');
          sb.Append('[').Append(r.L).Append(',').Append(r.T).Append(',').Append(r.R - r.L).Append(',').Append(r.B - r.T).Append(',').Append(IsZoomed(h) ? 1 : 0).Append(']');
          n++;
          return true;
        }, IntPtr.Zero);
        sb.Append("]}");
        outp.WriteLine(sb.ToString());
        outp.Flush();
      } catch (System.IO.IOException) { return; } catch { }
      Thread.Sleep(every);
    }
  }
}
