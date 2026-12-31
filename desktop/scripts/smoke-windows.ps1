# Starts the built app on a real Windows desktop and uses it: the editor loads, fills the
# window, saves a file through the Save dialog, connects to a team server, and keeps its
# storage and its choice of server after a restart. Meant for a throwaway machine: it changes
# a machine-wide WebView2 setting.
param([string]$Exe, [string]$Shots)
$ErrorActionPreference = "Stop"
# The environment variable for this has no effect on programs started as administrator.
$policy = "HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
New-Item -Force $policy | Out-Null
Set-ItemProperty $policy (Split-Path $Exe -Leaf) "--remote-debugging-port=9222"
New-Item -ItemType Directory -Force $Shots | Out-Null
$Shots = (Resolve-Path $Shots).Path
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Smoke -Name User -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string type, string title);
"@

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

# An AI endpoint that refuses browsers, as most do: the page alone cannot call it, the app can.
$endpoint = Start-Process node -ArgumentList "$PSScriptRoot/ai-endpoint.mjs" -PassThru -NoNewWindow
Start-Sleep 2
Check "the page alone cannot reach the AI endpoint" (Page "fetch('http://127.0.0.1:9444/v1/models').then(() => false, () => true)")
Page "localStorage.setItem('openvisio.ai', JSON.stringify({ baseUrl: 'http://127.0.0.1:9444/v1', apiKey: 'smoke-key', model: 'smoke-model' })), setTimeout(() => location.reload(), 100), true" | Out-Null
Start-Sleep 4
$press = "const press = (find) => new Promise((r, fail) => { let n = 0; const t = setInterval(() => { const b = [...document.querySelectorAll('button')].find(find); if (b) { clearInterval(t); b.click(); r() } else if (++n > 50) { clearInterval(t); fail(new Error('no ' + find)) } }, 100) });"
$answer = Page "(async () => { $press await press((b) => b.textContent.trim() === 'AI'); await press((b) => b.textContent.includes('AI agent settings')); await press((b) => b.textContent.includes('Test connection')); for (let i = 0; i < 100; i++) { const line = document.querySelector('.testline span'); if (line && line.textContent && !line.textContent.startsWith('Testing')) return line.textContent; await new Promise((r) => setTimeout(r, 100)) } return 'no answer' })()"
Write-Host "AI test: $answer"
Shot "0-ai-settings"
Check "Test connection works in the app" ($answer -like "*Works*")
# A trusted public certificate, through the system's TLS. Any answer from the endpoint will do.
$public = Page "fetch('./api/ai/forward', { headers: { 'X-AI-Endpoint': 'https://api.openai.com/v1/models' } }).then(async (r) => r.status + ' ' + r.headers.has('x-forward-failed') + ' ' + (await r.text()).slice(0, 200))"
Write-Host "https: $public"
Check "an https endpoint answers" ($public -like "401 false*")
Stop-Process -Id $endpoint.Id
Page "localStorage.removeItem('openvisio.ai'), setTimeout(() => location.reload(), 100), true" | Out-Null
Start-Sleep 4

$width = Page "innerWidth"
Write-Host "page size: $width x $(Page 'innerHeight')"
Check "the page fills the window" ($width -gt 780)
Page "localStorage.setItem('smoke', 'kept')" | Out-Null
Shot "1-editor"

# A short path without "~", which SendKeys would read as Enter.
$file = "C:\Users\Public\openvisio-smoke.vsdx"
Remove-Item $file -ErrorAction SilentlyContinue
Page "dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })), true" | Out-Null
# The first dialog on a fresh machine can take several seconds.
$dialog = [IntPtr]::Zero
for ($i = 0; $i -lt 60 -and $dialog -eq [IntPtr]::Zero; $i++) {
  Start-Sleep -Milliseconds 500
  $dialog = [Smoke.User]::FindWindow("#32770", "Save")
}
Check "Save opens the system's dialog" ($dialog -ne [IntPtr]::Zero)
Start-Sleep 3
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

$team = Start-Process node -ArgumentList "$PSScriptRoot/team-server.mjs" -PassThru -NoNewWindow
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
[Smoke.User]::SetCursorPos($screen.Width - 90, 40) | Out-Null
Start-Sleep 1
[Smoke.User]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
[Smoke.User]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep 2
Shot "4-server-dialog"
[System.Windows.Forms.SendKeys]::SendWait("127.0.0.1:9333{ENTER}")
Start-Sleep 5
Shot "5-team-server"
Check "it shows the team server" ((Page "location.origin") -eq "http://127.0.0.1:9333")

function Restart-App {
  $script:app.CloseMainWindow() | Out-Null
  Check "it closes" ($script:app.WaitForExit(15000))
  Start-Sleep 3
  $script:app = Start-Process $Exe -PassThru
  Start-Sleep 8
}
Restart-App
Check "it remembers the team server" ((Page "location.origin") -eq "http://127.0.0.1:9333")
Stop-Process -Id $team.Id
Restart-App
Shot "6-server-gone"
Check "without the team server it shows this computer" ((Page "location.origin") -eq "http://127.0.0.1:28417")
Check "storage is kept" ((Page "localStorage.getItem('smoke')") -eq "kept")
Stop-Process -Id $app.Id
