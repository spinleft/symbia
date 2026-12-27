#requires -Version 7.4
# Installs a private Windows x64 SDK for the Symbia Android preview.
[CmdletBinding()]
param(
    [switch]$AcceptSdkLicense,
    [switch]$DeviceOnly
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'This local Android installer targets x64 Windows.'
}
if (!$AcceptSdkLicense) {
    throw 'Read https://developer.android.com/studio/terms first. If you agree, run android-install.ps1 -AcceptSdkLicense.'
}
$androidRoot = Join-Path (Resolve-Path "$PSScriptRoot\..\..").Path '.data\android'
New-Item -Type Directory -Path $androidRoot -Force | Out-Null

function Install-SymbiaAndroidTool($url, $hash, $path, $check) {
    $target = Join-Path $androidRoot $path
    $marker = Join-Path $target '.symbia-package'
    $requiredFile = Join-Path $target $check
    if ((Test-Path $requiredFile) -and (Test-Path $marker) -and (Get-Content $marker -Raw).Trim() -eq $hash) {
        return
    }
    $zip = Join-Path $androidRoot ([IO.Path]::GetFileName($url))
    if (!(Test-Path $zip) -or (Get-FileHash -Algorithm SHA256 $zip).Hash -ne $hash) {
        Write-Host "Downloading $url"
        curl.exe --proto '=https' --proto-redir '=https' --fail --location --retry 3 --silent --show-error --remove-on-error --output $zip $url
        if ($LASTEXITCODE -or (Get-FileHash -Algorithm SHA256 $zip).Hash -ne $hash) {
            throw "Download or checksum failed for $zip"
        }
    }
    New-Item -Type Directory -Path $target -Force | Out-Null
    tar.exe -xf $zip -C $target --strip-components 1
    if ($LASTEXITCODE -or !(Test-Path $requiredFile)) { throw "Failed to install $path" }
    Set-Content -LiteralPath $marker -Value $hash -Encoding ascii
}

# Official Temurin release and Google SDK repository archives, pinned for repeatable local builds.
$googleRepo = 'https://dl.google.com/android/repository'
$jdkRelease = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2'
Install-SymbiaAndroidTool "$jdkRelease/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip" 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2' 'jdk' 'bin\java.exe'
Install-SymbiaAndroidTool "$googleRepo/platform-tools_r37.0.3-win.zip" '89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d' 'sdk\platform-tools' 'adb.exe'
Install-SymbiaAndroidTool "$googleRepo/platform-36_r02.zip" '37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e' 'sdk\platforms\android-36' 'android.jar'
Install-SymbiaAndroidTool "$googleRepo/build-tools_r36_windows.zip" 'aa1095cb14d83e483818a748a2c06faaeb8e601561b06a356a119a1b2ca280d3' 'sdk\build-tools\36.0.0' 'aapt2.exe'
if (!$DeviceOnly) {
    Install-SymbiaAndroidTool "$googleRepo/emulator-windows_x64-16970787.zip" 'd069eab462ea1da4a18e21b0887c4f95ea240ffba26a1760db056a6f1b0c0338' 'sdk\emulator' 'emulator.exe'
    Install-SymbiaAndroidTool "$googleRepo/sys-img/android/x86_64-35_r02.zip" '6dd7de33e63ef105cf2fabea6badda1dbe7665c96d8908e5f6e1407e63ff4556' 'sdk\system-images\android-35\default\x86_64' 'system.img'
}
Write-Host "Symbia Android tools ready in $androidRoot"
