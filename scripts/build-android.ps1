param(
    [string]$ServerUrl = "",
    [string]$OutputName = "lounge-tv-debug.apk"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$android = Join-Path $root "android"
$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $dist | Out-Null

$args = @(":app:assembleDebug")
if ($ServerUrl -ne "") { $args += "-Plounge.serverUrl=$ServerUrl" }

Push-Location $android
try {
    & ".\gradlew.bat" @args
    if ($LASTEXITCODE -ne 0) { throw "Android build failed" }
} finally {
    Pop-Location
}

$apk = Join-Path $android "app\build\outputs\apk\debug\app-debug.apk"
$out = Join-Path $dist $OutputName
Copy-Item $apk $out -Force
Write-Host "APK written to $out"
Get-Item $out | Select-Object FullName, Length
