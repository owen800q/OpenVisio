# Starts the built app on a real Windows desktop and uses it: the editor loads, fills the
# window, saves a file through the Save dialog, and keeps its storage after a restart.
param([string]$Exe, [string]$Shots)
$ErrorActionPreference = "Stop"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
New-Item -ItemType Directory -Force $Shots | Out-Null
$Shots = (Resolve-Path $Shots).Path
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

function Shot($name) {
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $picture.Size)
  $picture.Save((Join-Path $Shots "$name.png"))
}
function Page($expression) {
  $answer = node "$PSScriptRoot/page.mjs" $expression
  if ($LASTEXITCODE -ne 0) { Shot "failure"; throw "The page did not answer: $expression" }
  $answer | ConvertFrom-Json
}
function Check($what, $ok) {
  if (-not $ok) { Shot "failure"; throw "FAILED: $what" }
  Write-Host "ok: $what"
}

$app = Start-Process $Exe -PassThru
Start-Sleep 8
Check "the app is running" (-not $app.HasExited)
Check "the editor is loaded" (Page "new Promise(r => { const t = setInterval(() => { if (document.querySelector('svg')) { clearInterval(t); r(true) } }, 200) })")
Check "it is served from this computer" ((Page "location.origin") -eq "http://127.0.0.1:28417")
Check "sharing is off here" (-not (Page "fetch('./api/share').then(r => r.json()).then(b => b.enabled)"))
$width = Page "innerWidth"
Write-Host "page size: $width x $(Page 'innerHeight')"
Check "the page fills the window" ($width -gt 780)
Page "localStorage.setItem('smoke', 'kept')" | Out-Null
Shot "1-editor"

$file = Join-Path $env:TEMP "openvisio-smoke.vsdx"
Remove-Item $file -ErrorAction SilentlyContinue
Page "dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })), true" | Out-Null
Start-Sleep 5
Shot "2-save-dialog"
[System.Windows.Forms.SendKeys]::SendWait("^a$file{ENTER}")
Start-Sleep 4
Shot "3-saved"
Check "the drawing was saved" (Test-Path $file)
$head = [System.IO.File]::ReadAllBytes($file)[0..1]
Check "the file is a package" ($head[0] -eq 0x50 -and $head[1] -eq 0x4B)

Start-Process $Exe
Start-Sleep 4
Check "a second start uses the first window" ((Get-Process -Name $app.ProcessName).Count -eq 1)

$app.CloseMainWindow() | Out-Null
Check "it closes" ($app.WaitForExit(15000))
Start-Sleep 3
$app = Start-Process $Exe -PassThru
Check "storage is kept after a restart" ((Page "localStorage.getItem('smoke')") -eq "kept")
Stop-Process -Id $app.Id
