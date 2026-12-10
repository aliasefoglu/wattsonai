# Wattson AI - keeps the public demo (https://wattsonai.vercel.app) alive.
# Every 2 minutes it checks the public /api/health. After 2 failed checks in a row it runs
# start-demo.ps1 (which reuses a live tunnel, or opens a new one and pushes vercel.json).
#   Start (hidden):  powershell -ExecutionPolicy Bypass -WindowStyle Hidden -File .\watchdog-demo.ps1
#   Stop:            powershell -ExecutionPolicy Bypass -File .\watchdog-demo.ps1 -Stop
param([switch]$Stop, [string]$SiteUrl = 'https://wattsonai.vercel.app', [int]$IntervalSec = 120)
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$run = Join-Path $root '.run\demo'
New-Item -ItemType Directory -Force $run | Out-Null
$pidFile = Join-Path $run 'watchdog.pid'
$log = Join-Path $run 'watchdog.log'
function Log($t) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $t" | Add-Content -Path $log -Encoding utf8 }

if ($Stop) {
  if (Test-Path $pidFile) {
    $p = Get-Process -Id ([int](Get-Content $pidFile)) -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -match 'powershell') { Stop-Process -Id $p.Id -Force; Write-Host "Watchdog dayandirildi (PID $($p.Id))." }
    Remove-Item $pidFile -Force
  } else { Write-Host 'Watchdog islemirdi.' }
  exit 0
}

# only one watchdog at a time
if (Test-Path $pidFile) {
  $old = Get-Process -Id ([int](Get-Content $pidFile)) -ErrorAction SilentlyContinue
  if ($old -and $old.ProcessName -match 'powershell' -and $old.Id -ne $PID) { Write-Host "Watchdog artiq isleyir (PID $($old.Id))."; exit 0 }
}
$PID | Set-Content $pidFile
Log "watchdog started (PID $PID), site $SiteUrl, every $IntervalSec s"

function Test-Site {
  try {
    $r = Invoke-WebRequest -Uri "$SiteUrl/api/health?wd=$([DateTime]::UtcNow.Ticks)" -UseBasicParsing -TimeoutSec 30
    return ($r.StatusCode -eq 200 -and $r.Content -match '"status"\s*:\s*"ok"')
  } catch { return $false }
}

$fails = 0
while ($true) {
  if (Test-Site) {
    if ($fails -gt 0) { Log 'site OK again' }
    $fails = 0
  } else {
    $fails++
    Log "health check failed ($fails)"
    if ($fails -ge 2) {
      # is the tunnel itself dead (new URL needed) or only the backend / Vercel side?
      $tunnelOk = $false
      $tf = Join-Path $run 'tunnel-url.txt'
      if (Test-Path $tf) {
        try { $tunnelOk = (Invoke-WebRequest -Uri "$((Get-Content $tf -Raw).Trim())/api/health" -UseBasicParsing -TimeoutSec 20).StatusCode -eq 200 } catch { }
      }
      $sdArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $root 'start-demo.ps1'), '-SiteUrl', $SiteUrl)
      if (-not $tunnelOk) { $sdArgs += '-NewTunnel' }
      Log "restarting demo via start-demo.ps1 (tunnel ok: $tunnelOk)"
      try {
        $out = & powershell @sdArgs 2>&1 | Out-String
        $out -split "`r?`n" | Where-Object { $_.Trim() } | ForEach-Object { Log "  | $_" }
      } catch { Log "start-demo failed: $_" }
      $fails = 0
      Start-Sleep -Seconds 240   # give Vercel time to redeploy before checking again
      continue
    }
  }
  Start-Sleep -Seconds $IntervalSec
}
