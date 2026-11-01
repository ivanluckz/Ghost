// Ghost-Prime push-to-talk helper: watches ONE key or mouse button system-wide and prints when it
// goes down and up, so holding it works in any app (Electron's globalShortcut only reports presses).
// A low-level hook (SetWindowsHookEx WH_KEYBOARD_LL / WH_MOUSE_LL) on its own message loop. It only
// reports that the chosen key moved; nothing typed is recorded or printed.
//
// electron/ptt.js compiles this once with the .NET Framework's own csc.exe (part of Windows) into
// <userData>/bin/ and runs it as a child:   ptt-hook.exe <Key> [--suppress]
// (Compiled into PowerShell with Add-Type instead, the process is stopped by Windows' script scanning.)
//
// Keys: RControl LControl RShift LShift RMenu (Right Alt) LMenu CapsLock ScrollLock Pause Insert RWin Apps
//       F1..F24, or a mouse button: XButton1 (back side button) XButton2 (forward) MButton (wheel click).
// --suppress: the key's own effect is swallowed (Caps Lock doesn't toggle, the side button doesn't go
//             back a page). Ignored for Ctrl/Shift/Alt, which other shortcuts need.
// Prints one line per event: "ready <key>", "down", "up", "combo" (another key went down while the
// key was held: Right Ctrl+C is a shortcut, not a request), "error <message>". Exits when stdin closes.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class GpPttHook {
  delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int idHook, HookProc fn, IntPtr hMod, uint threadId);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
  [DllImport("user32.dll")] static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct KBD { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSE { public int x; public int y; public uint data; public uint flags; public uint time; public IntPtr extra; }

  static HookProc kbProc, msProc; // kept alive: the hooks call them
  static IntPtr kbHook = IntPtr.Zero, msHook = IntPtr.Zero;
  static int vk, button;
  static bool suppress, held;
  static uint loopThread;

  static void Say(string s) { try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch { } }

  static IntPtr OnKey(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      KBD k = (KBD)Marshal.PtrToStructure(lParam, typeof(KBD));
      int msg = wParam.ToInt32();
      bool isDown = msg == 0x100 || msg == 0x104, isUp = msg == 0x101 || msg == 0x105;
      if (vk != 0 && k.vk == (uint)vk) {
        if (isDown && !held) { held = true; Say("down"); }
        else if (isUp && held) { held = false; Say("up"); }
        if (suppress) return (IntPtr)1;
      } else if (held && isDown && vk != 0) Say("combo");
    }
    return CallNextHookEx(kbHook, nCode, wParam, lParam);
  }

  static IntPtr OnMouse(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      MOUSE m = (MOUSE)Marshal.PtrToStructure(lParam, typeof(MOUSE));
      int msg = wParam.ToInt32();
      int which = 0; bool isDown = false, isUp = false;
      if (msg == 0x20B || msg == 0x20C) { which = ((m.data >> 16) & 0xFFFF) == 1 ? 1 : 2; isDown = msg == 0x20B; isUp = msg == 0x20C; }
      else if (msg == 0x207 || msg == 0x208) { which = 3; isDown = msg == 0x207; isUp = msg == 0x208; }
      if (button != 0 && which == button) {
        if (isDown && !held) { held = true; Say("down"); }
        else if (isUp && held) { held = false; Say("up"); }
        if (suppress) return (IntPtr)1;
      } else if (held && vk != 0 && (msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20B || msg == 0x20A || msg == 0x20E)) {
        Say("combo"); // a click or scroll while the key is held (Ctrl+click, Ctrl+wheel zoom) is a shortcut, not a request
      }
    }
    return CallNextHookEx(msHook, nCode, wParam, lParam);
  }

  public static int Main(string[] args) {
    var keys = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase) {
      { "RControl", 0xA3 }, { "LControl", 0xA2 }, { "RShift", 0xA1 }, { "LShift", 0xA0 }, { "RMenu", 0xA5 }, { "LMenu", 0xA4 },
      { "CapsLock", 0x14 }, { "ScrollLock", 0x91 }, { "Pause", 0x13 }, { "Insert", 0x2D }, { "RWin", 0x5C }, { "Apps", 0x5D } };
    for (int i = 1; i <= 24; i++) keys["F" + i] = 0x6F + i;
    var mouse = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase) { { "XButton1", 1 }, { "XButton2", 2 }, { "MButton", 3 } };
    string label = args.Length > 0 ? args[0] : "RControl";
    bool wantSuppress = Array.IndexOf(args, "--suppress") > 0;
    if (keys.ContainsKey(label)) vk = keys[label];
    else if (mouse.ContainsKey(label)) button = mouse[label];
    else { Say("error unknown key " + label); return 2; }
    bool modifier = label.EndsWith("Control", StringComparison.OrdinalIgnoreCase) || label.EndsWith("Shift", StringComparison.OrdinalIgnoreCase) || label.EndsWith("Menu", StringComparison.OrdinalIgnoreCase);
    suppress = wantSuppress && !modifier;

    loopThread = GetCurrentThreadId();
    IntPtr mod = GetModuleHandle(null);
    // Both, always: the keyboard sees combos with a mouse-button trigger, and the mouse sees clicks/scrolls
    // made while a keyboard trigger is held (Right Ctrl+click must not send a voice request).
    kbProc = OnKey; kbHook = SetWindowsHookEx(13, kbProc, mod, 0);
    msProc = OnMouse; msHook = SetWindowsHookEx(14, msProc, mod, 0);
    if (kbHook == IntPtr.Zero || msHook == IntPtr.Zero) { Say("error SetWindowsHookEx failed (" + Marshal.GetLastWin32Error() + ")"); return 1; }
    // The parent is gone (stdin closed) → leave the message loop.
    Thread t = new Thread(() => { try { while (Console.In.ReadLine() != null) { } } catch { } PostThreadMessage(loopThread, 0x12, IntPtr.Zero, IntPtr.Zero); });
    t.IsBackground = true; t.Start();
    Say("ready " + label);
    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
    UnhookWindowsHookEx(kbHook);
    if (msHook != IntPtr.Zero) UnhookWindowsHookEx(msHook);
    return 0;
  }
}
