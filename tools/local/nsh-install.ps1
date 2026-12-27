#requires -Version 7.4
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'This local NSH installer targets x64 Windows.'
}
$cache = Join-Path (Resolve-Path "$PSScriptRoot\..\..").Path '.data'
$directory = Join-Path $cache 'nsh-sdk'
$version = '0.11.1'
$artifacts = [ordered]@{
    'nsh-windows-x86_64.zip' = '1fd76c6694523373cdcc0e7fdc9c9c18d3e8d4e8bd88e7c925d0a51134435be6'
    'nsh-web.tar.gz' = 'ff93fe790e0443219fe157598dee6bf35bc5cd7c7b6cfbd9a352f2ad72d613f3'
    'nsh-android.tar.gz' = '551749d79b656a8e786e6e30d475a055b6c01798676589b17dfd4e08494f8f89'
}
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$cli = Join-Path $directory 'nsh\bin\nsh.exe'
foreach ($name in $artifacts.Keys) {
    $file = Join-Path $cache $name
    if (!(Test-Path -LiteralPath $file)) {
        & curl.exe --proto '=https' --proto-redir '=https' --fail --location --retry 3 --remove-on-error --output $file "https://github.com/longbridge/nsh/releases/download/v$version/$name"
        if ($LASTEXITCODE) { throw "Could not download $name." }
    }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $artifacts[$name]) {
        throw "SHA-256 mismatch. Check $file before retrying."
    }
    $platform = $name.Split('-')[1].Split('.')[0]
    if ($platform -eq 'windows') {
        if ((Test-Path $cli) -and ((& $cli --version) -like "nsh $version *")) { continue }
    } else {
        $manifest = Join-Path $directory "nsh\components\$platform.json"
        if ((Test-Path $manifest) -and (Test-Path "$directory\nsh\runtime\$platform") -and
            (Get-Content $manifest -Raw | ConvertFrom-Json).version -eq $version) { continue }
    }
    & tar.exe -xf $file -C $directory
    if ($LASTEXITCODE) { throw "Could not extract $name." }
}
& $cli --version
if ($LASTEXITCODE) { throw 'Could not launch the NSH CLI.' }
