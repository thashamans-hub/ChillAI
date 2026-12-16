# Chill AI – setup
# Kontrollerar Node, Ollama och modeller, skapar konfiguration och kommandot chill.
$root = $PSScriptRoot
$ok = $true

function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Good($t) { Write-Host "  OK  $t" -ForegroundColor Green }
function Bad($t) { Write-Host "  FEL $t" -ForegroundColor Red; $script:ok = $false }
function Ask($q) { $a = Read-Host $q; return $a -match '^(j|y)' }

Write-Host "Chill AI setup" -ForegroundColor Magenta
Write-Host "App: $root"

Step "Node.js"
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { Good "node $(& node --version)" }
else { Bad "Node.js saknas - installera 18+ fran https://nodejs.org" }

Step "Ollama"
$ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollama) {
    $candidates = @("$env:LOCALAPPDATA\Programs\Ollama\ollama.exe", "C:\Program Files\Ollama\ollama.exe")
    $found = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($found) {
        $env:Path += ";" + (Split-Path $found)
        $ollama = Get-Command ollama -ErrorAction SilentlyContinue
    }
}
$ollamaRunning = $false
if ($ollama) {
    try { Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 | Out-Null; $ollamaRunning = $true } catch {}
}
if ($ollama -and $ollamaRunning) { Good "Ollama kor och svarar pa 127.0.0.1:11434" }
elseif ($ollama) { Bad "Ollama ar installerat men svarar inte - starta Ollama och kor SETUP.cmd igen" }
else { Bad "Ollama saknas - installera fran https://ollama.com" }

Step "Modeller"
if ($ollama -and $ollamaRunning) {
    $installed = (& ollama list) -join "`n"
    $map = @(
        @{ base = "qwen3.5:9b";        name = "chill-ai:thinker"; file = "Modelfile.thinker"; size = "6.6 GB" },
        @{ base = "qwen2.5-coder:14b"; name = "chill-ai:coder";   file = "Modelfile.coder";   size = "9 GB" }
    )
    foreach ($m in $map) {
        if ($installed -notmatch [regex]::Escape($m.base) -and $installed -notmatch [regex]::Escape($m.name)) {
            if (Ask "  $($m.base) saknas (~$($m.size)) - ladda ner nu? [j/N]") {
                & ollama pull $m.base
            } else {
                Bad "$($m.base) hoppades over"
                continue
            }
        }
        & ollama create $m.name -f (Join-Path $root "models\$($m.file)") | Out-Null
        if ($LASTEXITCODE -eq 0) { Good $m.name } else { Bad "kunde inte skapa $($m.name)" }
    }
} else {
    Bad "hoppar over modeller eftersom Ollama inte ar tillgangligt"
}

Step "Konfiguration"
$cfgDir = Join-Path $HOME ".chill"
$cfg = Join-Path $cfgDir "config.json"
if (-not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null }
if (-not (Test-Path $cfg)) {
    Copy-Item (Join-Path $root "chill.config.json") $cfg
    Good "skapade $cfg"
} else { Good "finns redan: $cfg" }

Step "Kommandot chill (PATH)"
$bin = Join-Path $HOME "bin"
if (-not (Test-Path $bin)) { New-Item -ItemType Directory -Force -Path $bin | Out-Null }
$shim = Join-Path $bin "chill.cmd"
@"
@echo off
rem Chill AI - globalt startkommando
node "$root\chill.mjs" %*
"@ | Set-Content -Path $shim -Encoding ASCII
Good "skrev $shim"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (($userPath -split ';') -notcontains $bin) {
    $newPath = if ($userPath.TrimEnd(';')) { $userPath.TrimEnd(';') + ";" + $bin } else { $bin }
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Good "la till $bin i PATH (oppna en ny terminal efterat)"
} else { Good "$bin finns redan i PATH" }

Step "Sjalvtest"
if ($node) { & node (Join-Path $root "chill.mjs") --check }

Write-Host ""
if ($ok) { Write-Host "Setup klar! Kor 'chill' i en ny terminal." -ForegroundColor Green }
else { Write-Host "Nagot saknas ovan - atgarda det och kor SETUP.cmd igen." -ForegroundColor Yellow }
