# Wattson AI - stop ONLY the public demo services (demo backend :8001 and its Cloudflare tunnel).
# The original backend (:8000), the local website (:4173/:5173) and Ollama keep running.
param([switch]$Quiet, [switch]$BackendOnly)   # -BackendOnly keeps the tunnel (and its URL) running
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$run = Join-Path $root '.run\demo'
function Say($t) { if (-not $Quiet) { Write-Host $t } else { Write-Host "   $t" } }
$stopped = 0

$names = if ($BackendOnly) { @('backend') } else { @('cloudflared', 'backend') }
foreach ($n in $names) {
  $f = Join-Path $run "$n.pid"
  if (Test-Path $f) {
    $procId = [int](Get-Content $f)
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    # only kill the PID if it is still the same kind of program (PIDs are reused)
    if ($p -and $p.ProcessName -in @('cloudflared', 'python', 'pythonw')) {
      Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue; Say "$n dayandirildi (PID $procId)."; $stopped++
    }
    Remove-Item $f -Force
  }
}
# fall back: anything still serving port 8001, and cloudflared processes pointing at it
Get-NetTCPConnection -LocalPort 8001 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -in @('python', 'pythonw')) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Say "Port 8001 azad edildi (PID $($p.Id))."; $stopped++ }
}
if (-not $BackendOnly) { Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match '127\.0\.0\.1:8001|localhost:8001' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Say "cloudflared dayandirildi (PID $($_.ProcessId))."; $stopped++ } }
if ($stopped -eq 0) { Say 'Isleyen demo servisi yox idi.' }
