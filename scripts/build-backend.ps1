param()

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root "backend"
$outDir = Join-Path $root "dist\node-server"

Write-Host "Syntax-checking Node backend..."
$files = @(
    "server.js", "tester.js",
    "src\store.js", "src\util.js", "src\server.js",
    "src\routes\auth.js", "src\routes\providers.js", "src\routes\imports.js",
    "src\routes\library.js", "src\routes\curation.js", "src\routes\devices.js",
    "src\routes\appApi.js", "src\routes\tests.js", "src\routes\resolve.js", "src\routes\artwork.js",
    "src\connectors\types.js", "src\connectors\m3u.js", "src\connectors\xtream.js",
    "src\connectors\stalker.js", "src\connectors\artwork.js", "src\connectors\index.js",
    "src\tester\probe.js"
)
Push-Location $backend
try {
    foreach ($f in $files) {
        & node --check $f
        if ($LASTEXITCODE -ne 0) { throw "syntax check failed: $f" }
    }

    if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    Copy-Item "server.js", "tester.js", "package.json", "package-lock.json" $outDir
    Copy-Item "src" (Join-Path $outDir "src") -Recurse

    Write-Host "Installing production dependencies into $outDir ..."
    Push-Location $outDir
    try {
        & npm install --omit=dev --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
    } finally {
        Pop-Location
    }
} finally {
    Pop-Location
}

Write-Host "Node server package written to $outDir"
Write-Host "Run it with: node server.js --addr 127.0.0.1:18080  (from that folder, or anywhere with LOUNGE_DB set)"
Get-ChildItem $outDir | Select-Object Name, Length
