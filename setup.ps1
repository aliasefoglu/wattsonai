# Wattson AI - one-time setup (no admin rights needed, no policy changes).
# Usage:  powershell -ExecutionPolicy Bypass -File .\setup.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
Write-Host '== Wattson AI setup ==' -ForegroundColor Cyan

$py = Get-Command python -ErrorAction SilentlyContinue
if (-not $py) { Write-Host 'Python 3.11+ tapilmadi. Anaconda ve ya python.org Python qurasdirin.' -ForegroundColor Red; exit 1 }
python --version
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host 'Node.js 20+ tapilmadi. https://nodejs.org' -ForegroundColor Red; exit 1 }
node --version

Write-Host '-- Python paketleri' -ForegroundColor Cyan
python -m pip install -r backend\requirements.txt
Write-Host '-- npm paketleri' -ForegroundColor Cyan
npm install
Write-Host '-- frontend build' -ForegroundColor Cyan
npm run build

Write-Host '-- Ollama' -ForegroundColor Cyan
$ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollama) {
  Write-Host 'Ollama tapilmadi (https://ollama.com). AI olmadan da sistem isleyir (deterministik cavablar).' -ForegroundColor Yellow
} else {
  $model = if ($env:OLLAMA_MODEL) { $env:OLLAMA_MODEL } else { 'qwen3:30b' }
  $tags = ollama list
  if ($tags -notmatch [regex]::Escape($model)) {
    Write-Host "Model $model yoxdur. Yuklemek ucun:  ollama pull $model   (~18 GB, bir defelik internet lazimdir)" -ForegroundColor Yellow
  } else { Write-Host "Model $model qurasdirilib." -ForegroundColor Green }
}
Write-Host 'Hazirdir. Ise salmaq:  .\start.ps1' -ForegroundColor Green
