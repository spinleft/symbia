#requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateSet('Start','Web','Windows','Android','Check','Test','Smoke','Status','PackageWeb')][string]$Action = 'Start',
    [ValidatePattern('^[a-zA-Z0-9._:-]+$')][string]$Device = 'emulator-5558'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$tools = Join-Path $root '.data\nsh-sdk'
$nsh = Join-Path $tools 'nsh\bin\nsh.exe'
$log = Join-Path $root '.data\nsh-preview'
$project = Join-Path $root 'apps\symbia'
if (!(Test-Path $nsh)) { throw 'Install the SDK with tools/local/nsh-install.ps1 first.' }
New-Item -ItemType Directory -Path $log -Force | Out-Null
function Test-PreviewPort([int]$Port) {
    $connection = [Net.Sockets.TcpClient]::new()
    try { $connection.Connect('127.0.0.1',$Port); return $true }
    catch { return $false }
    finally { $connection.Dispose() }
}
function Start-PreviewProcess([string]$Name,[string]$Exe,[string[]]$Arguments,[int]$Port) {
    if (Test-PreviewPort $Port) {
        if ($Name -eq 'proxy') {
            $response = Invoke-WebRequest "http://127.0.0.1:$Port/bridge.js" -TimeoutSec 5 -MaximumRedirection 0
            if (!$response.Content.Contains('symbia-editor')) {
                throw "Port $Port does not provide the Symbia gateway."
            }
        } else {
            $session = Join-Path $tools "nsh\dev-sessions\$Port.app"
            if (!(Test-Path $session) -or (Get-Content $session -Raw).Trim().Replace('\\?\','') -ne "$project\App.tsx") {
                throw "Port $Port is already in use by another service."
            }
        }
        Write-Host "$Name already listening on $Port"
        return
    }
    $envs = @{ LOCALAPPDATA=$tools }
    if ($Name -eq 'android') { $envs.USERPROFILE = Join-Path $root '.data\android\user' }
    $child = Start-Process -FilePath $Exe -ArgumentList $Arguments -WindowStyle Hidden -WorkingDirectory $root -Environment $envs -PassThru -RedirectStandardOutput "$log\$Name.log" -RedirectStandardError "$log\$Name.err.log"
    for ($n=0; $n -lt 300; $n++) {
        if ($child.HasExited) { Get-Content "$log\$Name.err.log" -Tail 12; throw "Cannot start $Name." }
        if (Test-PreviewPort $Port) {
            Write-Host "$Name listening on $Port"
            return
        }
        Start-Sleep -Milliseconds 250
    }
    throw "Timeout starting $Name. See $log."
}
if ($Action -eq 'Status') {
    foreach ($p in 4174,4175,8811,8812,8813) { Write-Host "$p $(Test-PreviewPort $p)" }
    return
}
if ($Action -in 'Test','Check','Smoke','PackageWeb') {
    $previous = $env:LOCALAPPDATA
    try {
        $env:LOCALAPPDATA = $tools
        if ($Action -eq 'PackageWeb') {
            & $nsh package --offline --target web $project -o "$root\target\nsh-package"
        } elseif ($Action -eq 'Smoke') {
            if (!(Test-PreviewPort 4175)) { throw 'Start the local NSH preview first.' }
            Get-Content -Raw -Encoding utf8 "$PSScriptRoot\nsh-smoke.test.tsx" | & $nsh test "$project\App.tsx"
        } else {
            if ($Action -eq 'Test') {
                & node.exe --test "$PSScriptRoot\nsh-preview.test.mjs" "$root/tools/browser/*.test.mjs"
                if ($LASTEXITCODE) { throw 'Editor, consent or gateway tests failed.' }
            }
            & $nsh $Action.ToLowerInvariant() $project
        }
        if ($LASTEXITCODE) { throw "NSH $Action failed." }
    } finally { $env:LOCALAPPDATA = $previous }
    return
}
if (!(Test-PreviewPort 4174)) { throw 'Start the local Symbia backend on port 4174 first.' }
if ((Invoke-RestMethod 'http://127.0.0.1:4174/api/v1/state' -TimeoutSec 5 -MaximumRedirection 0).demo -ne $true) {
    throw 'The local preview requires the Symbia test backend on port 4174.'
}
Start-PreviewProcess 'web' $nsh @('dev','apps/symbia','--server-only','--host','127.0.0.1','--port','8811','--auto-reload') 8811
Start-PreviewProcess 'proxy' (Get-Command node.exe).Source @('tools/local/nsh-preview.mjs') 4175
Write-Host 'Web http://127.0.0.1:4175/#/'
if ($Action -in 'Start','Windows') {
    Start-PreviewProcess 'windows' $nsh @('run','apps/symbia','--target','windows','--port','8812','--window-size','1260x880','--auto-reload') 8812
}
if ($Action -in 'Start','Android') {
    & "$PSScriptRoot\android.ps1" Start -Device $Device
    Start-PreviewProcess 'android' $nsh @('dev','apps/symbia','--target','android','--host','127.0.0.1','--device',$Device,'--port','8813','--auto-reload') 8813
}
