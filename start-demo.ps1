# Wattson AI - OPEN PUBLIC DEMO: demo backend (:8001) + Cloudflare Quick Tunnel + Vercel /api rewrite.
#   Visitor -> https://wattsonai.vercel.app -> (Vercel rewrite /api/*) -> https://<random>.trycloudflare.com -> 127.0.0.1:8001 -> Ollama
# No login: every visitor gets an own anonymous workspace; fair-use limits protect this computer (backend/energenius/demo.py).
# The original local app (backend :8000, website :4173/:5173), its data and Ollama are never touched.
#
# Usage:   powershell -ExecutionPolicy Bypass -File .\start-demo.ps1              start, or restart the backend and keep a running tunnel
#          powershell -ExecutionPolicy Bypass -File .\start-demo.ps1 -NewTunnel   also restart the tunnel (new URL -> vercel.json push)
#          powershell -ExecutionPolicy Bypass -File .\start-demo.ps1 -NoPush      do not commit/push vercel.json when the tunnel URL changed
# Stop:    powershell -ExecutionPolicy Bypass -File .\stop-demo.ps1
param([switch]$NewTunnel, [switch]$NoPush, [string]$SiteUrl = 'https://wattsonai.vercel.app')
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$run = Join-Path $root '.run\demo'                    # .run/ is git-ignored: PIDs, logs, tunnel URL
New-Item -ItemType Directory -Force $run | Out-Null
$port = 8001

function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   OK  $t" -ForegroundColor Green }
function Warn($t) { Write-Host "   !   $t" -ForegroundColor Yellow }
function Fail($t) { Write-Host "   XX  $t" -ForegroundColor Red; exit 1 }
function Get-Status($url) {
  try { (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0).StatusCode }
  catch { if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 } }
}
Remove-Item (Join-Path $run 'password.txt') -ErrorAction SilentlyContinue   # left over from the former login version

# ---------------------------------------------------------------- 1. Ollama
Step 'Ollama / Qwen'
try {
  $tags = Invoke-RestMethod 'http://127.0.0.1:11434/api/tags' -TimeoutSec 10
  if ($tags.models.name -contains 'qwen3:30b') { Ok 'Ollama isleyir, qwen3:30b movcuddur.' }
  else { Warn 'Ollama isleyir, amma qwen3:30b tapilmadi (ollama pull qwen3:30b).' }
} catch { Warn 'Ollama cavab vermir (port 11434). Ollama-ni basladin; analiz isleyecek, amma AI sohbeti olmayacaq.' }

# ---------------------------------------------------------------- 2. is the current tunnel still alive?
$tunnelFile = Join-Path $run 'tunnel-url.txt'
$keepTunnel = $false
if (-not $NewTunnel -and (Test-Path $tunnelFile) -and (Test-Path (Join-Path $run 'cloudflared.pid'))) {
  $cfPid = [int](Get-Content (Join-Path $run 'cloudflared.pid'))
  $cfp = Get-Process -Id $cfPid -ErrorAction SilentlyContinue
  if ($cfp -and $cfp.ProcessName -eq 'cloudflared') {
    $tunnel = (Get-Content $tunnelFile -Raw).Trim()
    # the process can outlive its Quick Tunnel ("Tunnel not found"): keep it only if the URL still answers
    $code = 0; for ($i = 0; $i -lt 3 -and $code -eq 0; $i++) { $code = Get-Status "$tunnel/api/health"; if ($code -eq 0) { Start-Sleep 2 } }
    if ($code -ne 0) { $keepTunnel = $true } else { Warn "Kohne tunnel artiq islemir ($tunnel); yenisi acilir." }
  }
}

# ---------------------------------------------------------------- 3. stop only the previous DEMO services
Step 'Kohne demo prosesleri'
if ($keepTunnel) { & (Join-Path $root 'stop-demo.ps1') -Quiet -BackendOnly } else { & (Join-Path $root 'stop-demo.ps1') -Quiet }

# ---------------------------------------------------------------- 4. demo backend
Step "Demo backend (127.0.0.1:$port)"
$dataDir = Join-Path $root 'data\public-demo'; $outDir = Join-Path $root 'outputs\public-demo'
New-Item -ItemType Directory -Force $dataDir, $outDir | Out-Null
$saved = @{}
$demoEnv = @{ ENERGENIUS_DATA_DIR = $dataDir; ENERGENIUS_OUTPUT_DIR = $outDir; WATTSON_PUBLIC_DEMO = '1';
              ENERGENIUS_MAX_UPLOAD_MB = '15'; PYTHONIOENCODING = 'utf-8'; ENERGENIUS_CORS = $SiteUrl }
foreach ($k in $demoEnv.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process'); [Environment]::SetEnvironmentVariable($k, $demoEnv[$k], 'Process') }
try {
  $be = Start-Process python -ArgumentList '-m','uvicorn','energenius.api:app','--host','127.0.0.1','--port',"$port" `
        -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $run 'backend.log') -RedirectStandardError (Join-Path $run 'backend.err.log')
} finally {
  foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
}
$be.Id | Out-File (Join-Path $run 'backend.pid') -Encoding ascii
$up = $false
for ($i = 0; $i -lt 60; $i++) { if ((Get-Status "http://127.0.0.1:$port/api/health") -eq 200) { $up = $true; break }; Start-Sleep 1 }
if (-not $up) { Fail "Demo backend baslamadi. Log: $run\backend.err.log" }
Ok "Backend isleyir (PID $($be.Id)), ictimai rejim: girissiz, her ziyaretcinin oz is sahesi."
if ((Get-Status "http://127.0.0.1:$port/api/ai/diagnostics") -eq 403) { Ok 'Inzibati endpoint-ler bagli (403).' } else { Fail 'Demo rejimi aktiv deyil!' }

# ---------------------------------------------------------------- 5. Cloudflare Quick Tunnel (free, no account)
Step 'Cloudflare Quick Tunnel'
if ($keepTunnel) { Ok "Movcud tunnel saxlanildi: $tunnel" }
else {
  $cfLog = Join-Path $run 'cloudflared.log'
  Remove-Item $cfLog -ErrorAction SilentlyContinue
  $cf = Start-Process cloudflared -ArgumentList 'tunnel','--no-autoupdate','--protocol','http2','--url',"http://127.0.0.1:$port",'--logfile',$cfLog `
        -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $run 'cloudflared.err.log') -RedirectStandardOutput (Join-Path $run 'cloudflared.out.log')
  $cf.Id | Out-File (Join-Path $run 'cloudflared.pid') -Encoding ascii
  $tunnel = $null
  for ($i = 0; $i -lt 60 -and -not $tunnel; $i++) {
    Start-Sleep 1
    foreach ($f in $cfLog, (Join-Path $run 'cloudflared.err.log')) {
      if (Test-Path $f) { $m = Select-String -Path $f -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1; if ($m) { $tunnel = $m.Matches[0].Value } }
    }
  }
  if (-not $tunnel) { Fail "Tunnel URL alinmadi. Log: $cfLog" }
  $tunnel | Out-File $tunnelFile -Encoding ascii
  Ok "Yeni tunnel: $tunnel"
}
$ready = $false
for ($i = 0; $i -lt 45; $i++) { if ((Get-Status "$tunnel/api/health") -eq 200) { $ready = $true; break }; Start-Sleep 2 }
if ($ready) { Ok 'Tunnel internetden catilir.' } else { Warn 'Tunnel hele cavab vermir (DNS yayilir); bir az sonra yeniden yoxlayin.' }

# ---------------------------------------------------------------- 6. Vercel: /api rewrite -> tunnel
Step 'Vercel konfiqurasiyasi (vercel.json)'
$vj = Join-Path $root 'vercel.json'
$cfg = [ordered]@{
  '$schema' = 'https://openapi.vercel.sh/vercel.json'
  rewrites  = @(
    [ordered]@{ source = '/api/:path*'; destination = "$tunnel/api/:path*" },
    [ordered]@{ source = '/((?!api/).*)'; destination = '/index.html' }
  )
}
$json = ($cfg | ConvertTo-Json -Depth 5)
$current = if (Test-Path $vj) { Get-Content $vj -Raw } else { '' }
if ($current -match [regex]::Escape($tunnel)) { Ok 'vercel.json artiq bu tunnele yonelib.' }
else {
  [IO.File]::WriteAllText($vj, $json + "`n", (New-Object Text.UTF8Encoding($false)))
  Ok 'vercel.json yenilendi.'
  if ($NoPush) { Warn "Push edilmedi (-NoPush). Elle: git add vercel.json; git commit -m 'demo: tunnel' -- vercel.json; git push origin main" }
  else {
    git -C $root add vercel.json
    git -C $root commit -q -m 'demo: point /api to the current Cloudflare tunnel' -- vercel.json
    git -C $root push -q origin main
    if ($LASTEXITCODE -ne 0) { Fail 'git push alinmadi. Elle push edin: git push origin main' }
    Ok 'GitHub-a push edildi; Vercel avtomatik yeniden deploy edir (adeten 1-2 deqiqe).'
  }
}
Write-Host '   Vercel yoxlanilir...' -NoNewline
$live = $false
for ($i = 0; $i -lt 60; $i++) {
  if ((Get-Status "$SiteUrl/api/health") -eq 200) { $live = $true; break }
  Write-Host '.' -NoNewline; Start-Sleep 5
}
Write-Host ''
if ($live) { Ok "$SiteUrl -> demo backend elaqesi isleyir." } else { Warn "Vercel hele kohne deploy-u gosterir. vercel.com panelinde son deploy-u yoxlayin." }

Step 'HAZIRDIR'
Write-Host "   Sayt:        $SiteUrl   (giris teleb olunmur)"
Write-Host "   Tunnel:      $tunnel"
Write-Host "   Loglar:      $run"
Write-Host '   Dayandirmaq: powershell -ExecutionPolicy Bypass -File .\stop-demo.ps1'
Write-Host '   Qeyd: komputer yuxu rejimine kecmemelidir; bu terminal baglansa da servisler isleyir.'
