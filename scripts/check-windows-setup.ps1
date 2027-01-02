# Installs the app through the installer card people download, clicks its Open
# button with the mouse, and checks that the app and its engine are really running, then uninstalls it.
# Open failed on every real release from 2026-12-01 to 2027-01-02 while CI only
# installed the plain NSIS file (#6367).
#   pwsh scripts/check-windows-setup.ps1 [-Release apps/desktop/release]
param([string]$Release = 'apps/desktop/release')
$ErrorActionPreference = 'Stop'
$log = Join-Path ([IO.Path]::GetTempPath()) 'nekko-agent-setup.log'
Add-Type -Namespace Nekko -Name Win -MemberDefinition @'
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct RECT { public int Left, Top, Right, Bottom; }
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out RECT r);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, System.UIntPtr extra);
'@
$null = [Nekko.Win]::SetProcessDPIAware()
function Installed { Get-Process NekkoAgent, nekkod -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\Programs\*" } }

$setup = Get-ChildItem $Release -Filter 'NekkoAgent-Setup-*-x64.exe' | Select-Object -First 1
if (-not $setup) { throw "No NekkoAgent-Setup-*-x64.exe in $Release." }
if (Installed) { throw 'Nekko Agent is already running, so this would prove nothing.' }
if (Test-Path "$env:LOCALAPPDATA\Programs\*\NekkoAgent.exe") { throw 'Nekko Agent is already installed here, and this check uninstalls it. Run it on a clean machine.' }
Remove-Item $log -ErrorAction SilentlyContinue
try {
  "Running $($setup.Name)"
  $card = Start-Process $setup.FullName -PassThru
  $null = $card.Handle # or ExitCode stays empty
  $deadline = (Get-Date).AddMinutes(5)
  while (-not ((Test-Path $log) -and (Select-String -Path $log -Pattern 'installed at' -Quiet))) {
    if ($card.HasExited) { throw 'The installer card closed before it had installed the app.' }
    if ((Get-Date) -gt $deadline) { throw 'The installer card did not install the app in 5 minutes.' }
    Start-Sleep -Seconds 1
  }
  Start-Sleep -Seconds 4 # the bar fills, then folds into the button
  if (Installed) { throw 'The app started before Open was clicked.' }
  $card.Refresh()
  $rect = New-Object Nekko.Win+RECT
  if ($card.MainWindowHandle -eq 0 -or -not [Nekko.Win]::GetWindowRect($card.MainWindowHandle, [ref]$rect)) { throw 'The installer card has no window.' }
  # Open's centre on the 640 x 440 card (button_rect in crates/nekko-setup/src/scene.rs).
  $x = [int]($rect.Left + ($rect.Right - $rect.Left) * 320 / 640)
  $y = [int]($rect.Top + ($rect.Bottom - $rect.Top) * 322 / 440)
  "Clicking Open at $x, $y"
  $null = [Nekko.Win]::SetForegroundWindow($card.MainWindowHandle)
  $null = [Nekko.Win]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 300
  [Nekko.Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero) # down
  Start-Sleep -Milliseconds 100
  [Nekko.Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) # up
  if (-not $card.WaitForExit(30000)) { throw 'The card is still open 30 seconds after Open was clicked.' }

  # A window and a running engine, still there a little later.
  $deadline = (Get-Date).AddSeconds(90)
  do {
    Start-Sleep -Seconds 2
    $window = Installed | Where-Object { $_.Name -eq 'NekkoAgent' -and $_.MainWindowHandle -ne 0 }
    $engine = Installed | Where-Object Name -eq 'nekkod'
  } until (($window -and $engine) -or (Get-Date) -gt $deadline)
  if (-not (Installed | Where-Object Name -eq 'NekkoAgent')) { throw 'Open did not start the app.' }
  if (-not $engine) { throw 'The app started but its engine did not.' }
  if (-not $window) { throw 'The app started but never showed a window.' }
  Start-Sleep -Seconds 15
  if (-not (Installed | Where-Object { $_.Name -eq 'NekkoAgent' -and $_.MainWindowHandle -ne 0 })) { throw 'The app closed within 15 seconds.' }
  if (-not (Installed | Where-Object Name -eq 'nekkod')) { throw 'The engine stopped within 15 seconds.' }
  'The card installed the app, and Open started it.'
} finally {
  if ($card -and -not $card.HasExited) { $card.Kill() }
  if (Test-Path $log) { '--- nekko-agent-setup.log'; Get-Content $log }
  Installed | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  $uninstaller = Get-ChildItem "$env:LOCALAPPDATA\Programs\*\Uninstall NekkoAgent.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($uninstaller) { Start-Process $uninstaller.FullName -ArgumentList '/S' -Wait }
}
