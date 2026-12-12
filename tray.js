// System tray icon, drawn by a hidden PowerShell process (WinForms NotifyIcon) so there are no npm dependencies.
// It talks to the app over the same local HTTP API the dashboard uses, and exits when the app does.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { PACKAGED, ROOT, DATA } from './store.js';
import { RUN_KEY, RUN_NAME, RUN_COMMAND } from './startup.js';

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$url = $env:MAYHEM_URL
$runKey = 'Registry::' + $env:MAYHEM_RUN_KEY.Replace('HKCU', 'HKEY_CURRENT_USER')

$tray = New-Object System.Windows.Forms.NotifyIcon
try {
  if ($env:MAYHEM_ICON.EndsWith('.ico')) { $tray.Icon = New-Object System.Drawing.Icon($env:MAYHEM_ICON) }
  else { $tray.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($env:MAYHEM_ICON) }
} catch { $tray.Icon = [System.Drawing.SystemIcons]::Application }
$tray.Text = 'Mayhem Stats (auto-import on)'

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open Mayhem Stats')
$open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
$import = $menu.Items.Add('Import games now')
[void]$menu.Items.Add('-')
$startup = New-Object System.Windows.Forms.ToolStripMenuItem 'Start when I log in'
[void]$menu.Items.Add($startup)
$folder = $menu.Items.Add('Open data folder')
[void]$menu.Items.Add('-')
$quit = $menu.Items.Add('Quit')
$tray.ContextMenuStrip = $menu

function Test-Startup { $null -ne (Get-ItemProperty -Path $runKey -Name $env:MAYHEM_RUN_NAME -ErrorAction SilentlyContinue) }

$menu.add_Opening({ $startup.Checked = Test-Startup })
$open.add_Click({ Start-Process $url })
$tray.add_MouseDoubleClick({ Start-Process $url })
$folder.add_Click({ Start-Process explorer.exe $env:MAYHEM_DATA })
$startup.add_Click({
  if (Test-Startup) { Remove-ItemProperty -Path $runKey -Name $env:MAYHEM_RUN_NAME }
  else { Set-ItemProperty -Path $runKey -Name $env:MAYHEM_RUN_NAME -Value $env:MAYHEM_RUN_COMMAND }
})
$import.add_Click({
  try {
    $r = Invoke-RestMethod -Method Post -Uri "$url/api/import-client" -ContentType 'application/json' -Body '{}'
    if ($r.added) { $msg = "Imported $($r.added) new game(s). $($r.total) saved in total." } else { $msg = "Already up to date ($($r.total) games)." }
    $tray.ShowBalloonTip(4000, 'Mayhem Stats', $msg, [System.Windows.Forms.ToolTipIcon]::Info)
  } catch {
    $err = $_.ErrorDetails.Message
    try { $err = ($err | ConvertFrom-Json).error } catch {}
    if (-not $err) { $err = $_.Exception.Message }
    $tray.ShowBalloonTip(5000, 'Mayhem Stats', "$err", [System.Windows.Forms.ToolTipIcon]::Warning)
  }
})
$quit.add_Click({ $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })

# Exit if the app itself stops, so no dead icon is left behind.
# Holds one handle to the app's process; HasExited is a cheap handle check (no process list).
$parent = [System.Diagnostics.Process]::GetProcessById([int]$env:MAYHEM_PID)
$watch = New-Object System.Windows.Forms.Timer
$watch.Interval = 5000
$watch.add_Tick({ if ($parent.HasExited) { $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() } })
$watch.Start()

$tray.Visible = $true
if ($env:MAYHEM_HELLO -eq '1') {
  $tray.ShowBalloonTip(5000, 'Mayhem Stats is running', 'It will import your Mayhem games automatically. Right-click this icon for options.', [System.Windows.Forms.ToolTipIcon]::Info)
}
[System.Windows.Forms.Application]::Run()
$tray.Dispose()
`;

// onQuit runs when the user picks Quit. If PowerShell fails, the app keeps running (Settings has a Quit button too).
export function startTray({ url, hello, onQuit, log }) {
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      MAYHEM_URL: url,
      MAYHEM_ICON: PACKAGED ? process.execPath : path.join(ROOT, 'build', 'icon.ico'),
      MAYHEM_DATA: DATA,
      MAYHEM_PID: String(process.pid),
      MAYHEM_RUN_KEY: RUN_KEY,
      MAYHEM_RUN_NAME: RUN_NAME,
      MAYHEM_RUN_COMMAND: RUN_COMMAND,
      MAYHEM_HELLO: hello ? '1' : '0',
    },
  });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));
  child.on('error', (e) => log(`Tray icon unavailable: ${e.message}`));
  child.on('exit', (code) => {
    if (code === 0) onQuit();
    else log(`Tray icon stopped unexpectedly (code ${code}). ${stderr.trim().slice(0, 500)}`);
  });
  return child;
}
