# Wattson AI - stop the processes started by start.ps1 (Ollama is left running).
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
foreach ($n in 'frontend', 'backend') {
  $f = Join-Path $root ".run\$n.pid"
  if (Test-Path $f) {
    $procId = [int](Get-Content $f)
    try { taskkill /PID $procId /T /F | Out-Null; Write-Host "$n dayandirildi (PID $procId)." } catch { Write-Host "$n artiq dayanib." }
    Remove-Item $f -Force
  }
}
# fall back to the listening ports in case the PID files are stale
foreach ($port in 8000, 4173, 5173) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -in @('python', 'node', 'pythonw')) {
      try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; Write-Host "Port $port azad edildi ($($p.ProcessName))." } catch {}
    }
  }
}
