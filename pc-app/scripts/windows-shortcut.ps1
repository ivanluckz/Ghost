# Windows: put a Ghost-Prime shortcut (the gem icon) on the Desktop and in the Start menu.
# The shortcut starts the built app straight through Electron, so no console window flashes up.
# It runs whatever is in out/: after pulling or editing code, rebuild with `npx electron-vite build`.
# Run: powershell -ExecutionPolicy Bypass -File scripts\windows-shortcut.ps1
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
$icon = Join-Path $root 'assets\icons\ghost-prime.ico'
if (-not (Test-Path $electron)) { throw "Electron is missing: run npm install --legacy-peer-deps first" }
if (-not (Test-Path (Join-Path $root 'out\main'))) { throw "No build yet: run npx electron-vite build first" }

$shell = New-Object -ComObject WScript.Shell
foreach ($dir in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Ghost-Prime.lnk'))
  $lnk.TargetPath = $electron
  $lnk.Arguments = '.'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = "$icon,0"
  $lnk.Description = 'Ghost-Prime voice assistant'
  $lnk.Save()
  Write-Output "made $($lnk.FullName)"
}
