#requires -Version 7.4
# Reuse an authorized device or boot the worktree's own AVD. Does not launch NSH.
[CmdletBinding()]
param(
    [ValidateSet('Env', 'Start', 'Status', 'Stop')][string]$Action = 'Start',
    [string]$Device = 'emulator-5558',
    [ValidateRange(1,65535)][int[]]$Port = @(4175)
)
$ErrorActionPreference = 'Stop'
$androidRoot = Join-Path (Resolve-Path "$PSScriptRoot\..\..").Path '.data\android'
$env:ANDROID_HOME = Join-Path $androidRoot 'sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:JAVA_HOME = Join-Path $androidRoot 'jdk'
$env:ANDROID_USER_HOME = Join-Path $androidRoot 'user\.android'
$env:ANDROID_AVD_HOME = Join-Path $env:ANDROID_USER_HOME 'avd'
$env:ANDROID_EMULATOR_HOME = $env:ANDROID_USER_HOME
$env:ANDROID_SERIAL = $Device
$toolsPath = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;"
if (!$env:PATH.StartsWith($toolsPath)) { $env:PATH = $toolsPath + $env:PATH }
$androidAdb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
if (!(Test-Path $androidAdb)) {
    throw 'Android SDK is missing. See tools/local/android.md for installation.'
}
New-Item -ItemType Directory -Path $env:ANDROID_AVD_HOME -Force | Out-Null
if ($Action -eq 'Env') { return }
if ($Action -eq 'Status') {
    & $androidAdb devices -l
    if ($LASTEXITCODE) { throw 'Cannot list Android devices.' }
    return
}

function Test-SymbiaEmulator {
    $names = & $androidAdb -s $Device emu avd name 2>$null
    return ($LASTEXITCODE -eq 0 -and $names -contains 'Symbia_API_35')
}

if ($Action -eq 'Stop') {
    if ($Device -ne 'emulator-5558' -or !(Test-SymbiaEmulator)) {
        throw 'Stop only applies to the running Symbia_API_35 emulator.'
    }
    & $androidAdb -s $Device emu kill
    if ($LASTEXITCODE) { throw 'Could not stop Symbia_API_35.' }
    return
}

function Start-SymbiaEmulator {
    $emulator = Join-Path $env:ANDROID_HOME 'emulator\emulator.exe'
    if (!(Test-Path $emulator)) {
        throw 'The emulator is missing. Install it or use -Device <serial> with a connected device.'
    }
    $avd = Join-Path $env:ANDROID_AVD_HOME 'Symbia_API_35.avd'
    New-Item -ItemType Directory -Path $avd -Force | Out-Null
    @(
        'avd.ini.encoding=UTF-8'
        "path=$avd"
        'target=android-35'
    ) | Set-Content "$env:ANDROID_AVD_HOME\Symbia_API_35.ini" -Encoding utf8NoBOM
    @(
        'AvdId=Symbia_API_35'
        'avd.ini.displayname=Symbia API 35'
        'abi.type=x86_64'
        'tag.id=default'
        'image.sysdir.1=system-images\android-35\default\x86_64\'
        'hw.cpu.arch=x86_64'
        'hw.cpu.ncore=4'
        'hw.ramSize=3072'
        'vm.heapSize=256'
        'disk.dataPartition.size=4096M'
        'hw.lcd.width=900'
        'hw.lcd.height=1920'
        'hw.lcd.density=360'
        'hw.keyboard=yes'
        'hw.gpu.enabled=yes'
        'hw.gpu.mode=auto'
        'skin.dynamic=yes'
        'showDeviceFrame=no'
    ) | Set-Content "$avd\config.ini" -Encoding ascii
    # The emulator window is the interactive Android preview.
    $process = Start-Process $emulator -PassThru -WorkingDirectory $androidRoot -ArgumentList @(
        '-avd','Symbia_API_35','-port','5558','-no-snapshot','-no-boot-anim','-no-audio',
        '-camera-front','none','-camera-back','none','-no-metrics'
    ) -RedirectStandardOutput "$androidRoot\emulator.log" -RedirectStandardError "$androidRoot\emulator-error.log"
    return $process
}

$devices = & $androidAdb devices
if ($LASTEXITCODE) { throw 'Cannot list Android devices.' }
$present = $devices -match ('^' + [regex]::Escape($Device) + '\s')
$boot = $null
if ($Device -eq 'emulator-5558') {
    if (!$present) { $boot = Start-SymbiaEmulator }
} elseif (!$present -or !($present -match '\sdevice$')) {
    throw "Device $Device is missing or unauthorized. Check android.ps1 Status."
}
$deadline = [datetime]::UtcNow.AddMinutes(4)
while ((& $androidAdb -s $Device shell getprop sys.boot_completed 2>$null) -ne '1') {
    if (($boot -and $boot.HasExited) -or [datetime]::UtcNow -gt $deadline) {
        throw "Device $Device did not boot. See $androidRoot\emulator.log and emulator-error.log."
    }
    Start-Sleep -Seconds 2
}
if ($Device -eq 'emulator-5558' -and !(Test-SymbiaEmulator)) {
    throw 'Port 5558 belongs to another emulator.'
}
foreach ($number in $Port) {
    $mapping = & $androidAdb -s $Device reverse --list
    if ($LASTEXITCODE) { throw 'Cannot check existing port mappings.' }
    if ($mapping -match "\btcp:$number\s+tcp:$number\s*$") { continue }
    & $androidAdb -s $Device reverse --no-rebind "tcp:$number" "tcp:$number" | Out-Null
    if ($LASTEXITCODE) { throw "Unable to forward tcp:$number for $Device." }
}
Write-Host "Ready: $Device. Forwarded loopback ports: $($Port -join ', ')."
