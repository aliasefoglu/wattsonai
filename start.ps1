# Wattson AI - start backend (FastAPI :8000) and website.
# Usage:  powershell -ExecutionPolicy Bypass -File .\start.ps1          (production build, http://127.0.0.1:4173)
#         powershell -ExecutionPolicy Bypass -File .\start.ps1 -Dev     (Vite dev server, http://127.0.0.1:5173)
param([switch]$Dev, [switch]$NoWarmup)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$run = Join-Path $root '.run'
New-Item -ItemType Directory -Force $run | Out-Null
New-Item -ItemType Directory -Force (Join-Path $root 'outputs') | Out-Null
$env:PYTHONIOENCODING = 'utf-8'

function Get-Json($url) {
  $r = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 10
  [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json
}
function Test-Port($port) { try { (New-Object Net.Sockets.TcpClient('127.0.0.1', $port)).Close(); $true } catch { $false } }

if (Test-Port 8000) { Write-Host 'Backend artiq isleyir (port 8000).' -ForegroundColor Yellow }
else {
  $be = Start-Process python -ArgumentList '-m','uvicorn','energenius.api:app','--host','127.0.0.1','--port','8000' `
        -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Minimized -PassThru `
        -RedirectStandardOutput (Join-Path $root 'outputs\backend.log') -RedirectStandardError (Join-Path $root 'outputs\backend.err.log')
  $be.Id | Out-File (Join-Path $run 'backend.pid')
  Write-Host "Backend basladildi (PID $($be.Id))."
}

$port = if ($Dev) { 5173 } else { 4173 }
if (Test-Port $port) { Write-Host "Veb sayt artiq isleyir (port $port)." -ForegroundColor Yellow }
else {
  if (-not $Dev -and -not (Test-Path (Join-Path $root 'dist\index.html'))) { npm run build }
  $npmArgs = if ($Dev) { @('run','dev') } else { @('run','preview') }
  $fe = Start-Process npm.cmd -ArgumentList $npmArgs -WorkingDirectory $root -WindowStyle Minimized -PassThru `
        -RedirectStandardOutput (Join-Path $root 'outputs\frontend.log') -RedirectStandardError (Join-Path $root 'outputs\frontend.err.log')
  $fe.Id | Out-File (Join-Path $run 'frontend.pid')
  Write-Host "Veb sayt basladildi (PID $($fe.Id))."
}

Write-Host 'Backend gozlenilir...'
for ($i = 0; $i -lt 60 -and -not (Test-Port 8000); $i++) { Start-Sleep -Seconds 1 }
if (-not (Test-Port 8000)) { Write-Host 'Backend 60 s erzinde baslamadi. outputs\backend.err.log faylina baxin.' -ForegroundColor Red }

try {
  $ai = Get-Json http://127.0.0.1:8000/api/ai/health
  Write-Host ("Lokal AI: " + $ai.message + " (model: " + $ai.model + ")")
  if ($ai.model_available -and -not $NoWarmup) {
    Write-Host 'Model yaddasa yuklenir (arxa fonda, ~1 deq)...'
    Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', 'Invoke-RestMethod -Method Post http://127.0.0.1:8000/api/ai/warmup -TimeoutSec 600' | Out-Null
  }
} catch { Write-Host 'AI statusu alinmadi.' -ForegroundColor Yellow }

Write-Host ''
Write-Host "Veb sayt:  http://127.0.0.1:$port" -ForegroundColor Green
Write-Host 'Backend:   http://127.0.0.1:8000   (API senedleri: /docs)' -ForegroundColor Green
Write-Host 'Dayandirmaq:  .\stop.ps1'
