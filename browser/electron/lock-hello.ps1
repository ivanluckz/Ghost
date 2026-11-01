# Ghost-Prime lock: asks Windows Hello (UserConsentVerifier) for a yes/no.
# Ghost-Prime never sees or stores any biometric data; Windows only answers
# Verified / Canceled / DeviceNotPresent / NotConfiguredForUser / ...
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File lock-hello.ps1 -Mode check
#   powershell -NoProfile -ExecutionPolicy Bypass -File lock-hello.ps1 -Mode verify -Hwnd 1234 -MessageB64 <base64 utf8>
#
# Prints one JSON line: {"ok":true,"result":"Verified","how":"window"}
# Needs Windows PowerShell 5.1 (WinRT type projection), not PowerShell 7.
param(
  [ValidateSet('check', 'verify')][string]$Mode = 'check',
  [string]$Hwnd = '0',
  [string]$MessageB64 = ''
)
$ErrorActionPreference = 'Stop'

function Out-Json($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $null = [Windows.Foundation.IAsyncOperation`1, Windows.Foundation, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]

  function Await($op, [Type]$resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
    # The dialog waits on the user; Ghost-Prime kills this process after its own timeout.
    $null = $task.Wait(-1)
    $task.Result
  }

  if ($Mode -eq 'check') {
    $a = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
    Out-Json @{ ok = $true; result = "$a" }
    exit 0
  }

  $message = 'Unlock Ghost-Prime'
  if ($MessageB64) { $message = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($MessageB64)) }
  $resultType = [Windows.Security.Credentials.UI.UserConsentVerificationResult]

  # Preferred: IUserConsentVerifierInterop::RequestVerificationForWindowAsync(hwnd),
  # which parents the Hello dialog to the Ghost-Prime window so it opens in front.
  $op = $null
  $how = 'plain'
  $h = [Int64]0
  [void][Int64]::TryParse($Hwnd, [ref]$h)
  if ($h -ne 0) {
    try {
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GpHelloInterop {
  [DllImport("combase.dll", PreserveSig = true)]
  static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string s, int len, out IntPtr hstr);
  [DllImport("combase.dll", PreserveSig = true)]
  static extern int WindowsDeleteString(IntPtr hstr);
  [DllImport("combase.dll", PreserveSig = true)]
  static extern int RoGetActivationFactory(IntPtr classId, ref Guid iid, out IntPtr factory);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)]
  delegate int RequestForWindow(IntPtr self, IntPtr hwnd, IntPtr message, ref Guid riid, out IntPtr op);

  public static IntPtr Request(long hwnd, string message, Guid riid) {
    IntPtr cls = IntPtr.Zero, msg = IntPtr.Zero, factory = IntPtr.Zero, op = IntPtr.Zero;
    string name = "Windows.Security.Credentials.UI.UserConsentVerifier";
    Marshal.ThrowExceptionForHR(WindowsCreateString(name, name.Length, out cls));
    try {
      Guid iid = new Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"); // IUserConsentVerifierInterop
      Marshal.ThrowExceptionForHR(RoGetActivationFactory(cls, ref iid, out factory));
      Marshal.ThrowExceptionForHR(WindowsCreateString(message, message.Length, out msg));
      // vtable: IUnknown(3) + IInspectable(3) -> slot 6
      IntPtr vtbl = Marshal.ReadIntPtr(factory);
      IntPtr fn = Marshal.ReadIntPtr(vtbl, 6 * IntPtr.Size);
      RequestForWindow call = (RequestForWindow)Marshal.GetDelegateForFunctionPointer(fn, typeof(RequestForWindow));
      Marshal.ThrowExceptionForHR(call(factory, new IntPtr(hwnd), msg, ref riid, out op));
      return op;
    } finally {
      if (msg != IntPtr.Zero) WindowsDeleteString(msg);
      if (cls != IntPtr.Zero) WindowsDeleteString(cls);
      if (factory != IntPtr.Zero) Marshal.Release(factory);
    }
  }
}
'@
      $opType = [Windows.Foundation.IAsyncOperation`1].MakeGenericType($resultType)
      $ptr = [GpHelloInterop]::Request($h, $message, $opType.GUID)
      $op = [System.Runtime.InteropServices.Marshal]::GetObjectForIUnknown($ptr)
      [void][System.Runtime.InteropServices.Marshal]::Release($ptr)
      $how = 'window'
    } catch {
      $op = $null
      $how = 'plain'
      $interopError = "$($_.Exception.Message)"
    }
  }
  if ($null -eq $op) {
    $op = [Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($message)
  }
  $r = Await $op $resultType
  $out = @{ ok = $true; result = "$r"; how = $how }
  if ($interopError) { $out.interopError = $interopError }
  Out-Json $out
  exit 0
} catch {
  Out-Json @{ ok = $false; result = 'Error'; error = "$($_.Exception.Message)" }
  exit 1
}
