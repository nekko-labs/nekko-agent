# Installs the app through the installer card people download, presses Open, and
# checks that the app and its engine are really running, then uninstalls it.
# Open failed on every real release from 2026-12-01 to 2027-01-02 while CI only
# installed the plain NSIS file (#6367).
#   pwsh scripts/check-windows-setup.ps1 [-Release apps/desktop/release]
param([string]$Release = 'apps/desktop/release')
$ErrorActionPreference = 'Stop'
$log = Join-Path ([IO.Path]::GetTempPath()) 'nekko-agent-setup.log'
function Installed { Get-Process NekkoAgent, nekkod -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\Programs\*" } }

$setup = Get-ChildItem $Release -Filter 'NekkoAgent-Setup-*-x64.exe' | Select-Object -First 1
if (-not $setup) { throw "No NekkoAgent-Setup-*-x64.exe in $Release." }
if (Installed) { throw 'Nekko Agent is already running, so this would prove nothing.' }
Remove-Item $log -ErrorAction SilentlyContinue
try {
  "Running $($setup.Name) --headless --open"
  # Not -Wait: that also waits for the app the card starts.
  $card = Start-Process $setup.FullName -ArgumentList '--headless', '--open' -PassThru
  $null = $card.Handle # or ExitCode stays empty
  if (-not $card.WaitForExit(300000)) { $card.Kill(); throw 'The installer card did not finish in 5 minutes.' }
  if ($card.ExitCode -ne 0) { throw "The installer card failed with exit code $($card.ExitCode)." }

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
  if (Test-Path $log) { '--- nekko-agent-setup.log'; Get-Content $log }
  Installed | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  $uninstaller = Get-ChildItem "$env:LOCALAPPDATA\Programs\*\Uninstall NekkoAgent.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($uninstaller) { Start-Process $uninstaller.FullName -ArgumentList '/S' -Wait }
}
