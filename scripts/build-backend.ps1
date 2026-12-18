param(
    [string]$Go = "go"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root "backend"
$dist = Join-Path $root "dist"

New-Item -ItemType Directory -Force -Path (Join-Path $dist "windows"), (Join-Path $dist "linux") | Out-Null

Push-Location $backend
try {
    Write-Host "Running Go tests..."
    & $Go test ./...
    if ($LASTEXITCODE -ne 0) { throw "go test failed" }

    Write-Host "Building Windows server and tester..."
    & $Go build -trimpath -ldflags "-s -w" -o (Join-Path $dist "windows\lounge-server.exe") ./cmd/server
    if ($LASTEXITCODE -ne 0) { throw "server build failed" }
    & $Go build -trimpath -ldflags "-s -w" -o (Join-Path $dist "windows\lounge-tester.exe") ./cmd/tester
    if ($LASTEXITCODE -ne 0) { throw "tester build failed" }

    Write-Host "Building Linux amd64 server..."
    $env:GOOS = "linux"; $env:GOARCH = "amd64"; $env:CGO_ENABLED = "0"
    & $Go build -trimpath -ldflags "-s -w" -o (Join-Path $dist "linux\lounge-server") ./cmd/server
    if ($LASTEXITCODE -ne 0) { throw "linux server build failed" }
    Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED -ErrorAction SilentlyContinue
} finally {
    Pop-Location
}

Write-Host "Artifacts written to $dist"
Get-ChildItem -Recurse $dist -File | Select-Object FullName, Length
