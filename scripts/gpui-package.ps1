[CmdletBinding()]
param(
    [uri]$Instance = "http://127.0.0.1:3000/"
)

$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT" -or [Environment]::Is64BitOperatingSystem -eq $false) {
    throw "Build this package on Windows x64."
}
if (!$Instance.IsAbsoluteUri -or $Instance.UserInfo -or
    !($Instance.Scheme -eq "https" -or ($Instance.Scheme -eq "http" -and $Instance.IsLoopback)) -or
    $Instance.Query -or $Instance.Fragment -or
    $Instance.AbsolutePath -notmatch '^/(?:|(?:i|answers|p|u)/[a-zA-Z0-9_-]+|explore|knowledge|questions|search|tasks|practices)/?$') {
    throw "Choose a public HTTPS reading path or a loopback HTTP demo without credentials or parameters."
}

$root = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $root
try {
    $hostName = (rustc -vV | Select-String '^host: ').Line
    if ($hostName -ne "host: x86_64-pc-windows-msvc") { throw "Use the x86_64-pc-windows-msvc Rust toolchain." }
    cargo build -p symbia-desktop --release --locked
    if ($LASTEXITCODE -ne 0) { throw "Desktop build failed." }

    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "target" }
    $exe = (Resolve-Path -LiteralPath (Join-Path $target "release/symbia-desktop.exe")).Path
    $outDir = Join-Path $root "target/packages"
    [void](New-Item -Path $outDir -ItemType Directory -Force)
    $output = Join-Path $outDir "symbia-desktop-windows-x64.zip"
    Add-Type -AssemblyName System.IO.Compression
    $files = [ordered]@{
        "symbia-desktop.exe" = $exe
        "LICENSE.txt" = (Join-Path $root "LICENSE")
        "README.txt" = (Join-Path $root "crates/desktop/portable.txt")
        "IBMPlexSans-OFL.txt" = (Join-Path $root "crates/web/fonts/OFL.txt")
        "NotoSansSC-OFL.txt" = (Join-Path $root "crates/web/fonts/NotoSansSC-OFL.txt")
    }
    $bytes = [System.IO.MemoryStream]::new()
    $archive = [System.IO.Compression.ZipArchive]::new($bytes, [System.IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($filename in (@($files.Keys) + "instance.txt")) {
            $entry = $archive.CreateEntry($filename)
            $data = $entry.Open()
            try {
                if ($filename -eq "instance.txt") {
                    $contents = [Text.Encoding]::UTF8.GetBytes($Instance.AbsoluteUri)
                } else {
                    $contents = [System.IO.File]::ReadAllBytes($files[$filename])
                }
                $data.Write($contents, 0, $contents.Length)
            } finally { $data.Dispose() }
        }
    } finally { $archive.Dispose() }

    $bytes.Position = 0
    $check = [System.IO.Compression.ZipArchive]::new($bytes, [System.IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        if ($check.Entries.Count -ne ($files.Count + 1)) { throw "Unexpected package contents." }
        foreach ($filename in $files.Keys) {
            $entry = $check.GetEntry($filename)
            if (!$entry) { throw "Missing $filename" }
            $stream = $entry.Open()
            try {
                $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
                if ($actual -ne (Get-FileHash -LiteralPath $files[$filename] -Algorithm SHA256).Hash) {
                    throw "Package verification failed for $filename"
                }
            } finally { $stream.Dispose() }
        }
        $reader = [System.IO.StreamReader]::new($check.GetEntry("instance.txt").Open())
        try {
            if ($reader.ReadToEnd() -cne $Instance.AbsoluteUri) { throw "Incorrect server path." }
        } finally { $reader.Dispose() }
    } finally { $check.Dispose() }
    [System.IO.File]::WriteAllBytes($output, $bytes.ToArray())
    $bytes.Dispose()
    $digest = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText("$output.sha256", "$digest  $(Split-Path -Leaf $output)`n", [Text.Encoding]::ASCII)
    Write-Output "Verified $output"
    Write-Output "SHA256 $digest"
} finally {
    Pop-Location
}
