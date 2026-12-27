# Local integration only. No production connection strings or OAuth credentials needed.
[CmdletBinding()]
param(
    [ValidateSet('Start', 'Restart', 'Status', 'Stop', 'Test', 'AnalyzePosts', 'UpgradePostAnalysis', 'AnalysisStatus')][string]$Action = 'Start',
    [switch]$LiveModel,
    [switch]$PostAnalysis,
    [switch]$DiscussionAnalysis,
    [string]$PostId,
    [string]$SearchMonthlyTokens = '1500000',
    [string]$SearchDailyTokens = '600000',
    [string]$PersonalMonthlyTokens = '1500000'
)
$ErrorActionPreference = 'Stop'
function Get-TokenQuota([string]$Value, [long]$Minimum) {
    if ($Value -eq 'unlimited') { return 'unlimited' }
    if ($Value -cnotmatch '^[0-9]{1,16}$' -or [long]$Value -lt $Minimum -or [long]$Value -gt 9007199254740991) {
        throw "Use unlimited or a whole token amount between $Minimum and 9007199254740991."
    }
    return [string][long]$Value
}
$SearchMonthlyTokens = Get-TokenQuota $SearchMonthlyTokens 16384
$SearchDailyTokens = Get-TokenQuota $SearchDailyTokens 16384
$PersonalMonthlyTokens = Get-TokenQuota $PersonalMonthlyTokens 36864
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$local = Join-Path $root '.data\local-dev'
$database = Join-Path $local 'postgres'
$passwordFile = Join-Path $local 'postgres.key'
$binary = Join-Path $local 'symbia-local.exe'
$web = 'http://127.0.0.1:4174'

function Get-LocalWebProcess {
    Get-Process -Name 'symbia-local' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $binary }
}

function Test-LocalWeb {
    try {
        $result = Invoke-WebRequest -UseBasicParsing "$web/api/v1/state" -TimeoutSec 3
        return ($result.Headers['Content-Type'] -match 'application/json' -and
            ($result.Content | ConvertFrom-Json).demo -eq $true)
    } catch { return $false }
}

function Get-LocalInferenceEnvironment([string]$common) {
    if (!(Get-Command Start-Process).Parameters.ContainsKey('Environment')) {
        throw 'LiveModel requires PowerShell 7.4 or newer.'
    }
    # Read only these three entries. Never source the file, copy it to the
    # worktree, or pass secrets through argv, the build or the database tools.
    $file = Join-Path (Split-Path $common -Parent) '.env'
    $config = @{}
    foreach ($line in [IO.File]::ReadAllLines($file)) {
        if ($line -cmatch '^\s*(PUBLIC_LLM_(?:API_KEY|BASE_URL|MODEL))\s*=\s*(.*)$') {
            $config[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
        }
    }
    if (!$config.PUBLIC_LLM_MODEL -or !$config.PUBLIC_LLM_API_KEY -or
        $config.PUBLIC_LLM_BASE_URL -notmatch '^https://[a-zA-Z0-9.-]+(:\d+)?(/v1)?/?$') {
        throw 'Set PUBLIC_LLM_BASE_URL, PUBLIC_LLM_MODEL and PUBLIC_LLM_API_KEY in the main checkout .env.'
    }
    $config.SYMBIA_LOCAL_INFERENCE = 'on'
    $config.SYMBIA_LOCAL_INTERACTIVE_TOKENS = [string]$PersonalMonthlyTokens
    $config.PUBLIC_BUDGET_TOKENS = [string]$SearchMonthlyTokens
    $config.PUBLIC_ANSWER_BUDGET_TOKENS = [string]$SearchMonthlyTokens
    $config.PUBLIC_DAILY_BUDGET_TOKENS = [string]$SearchDailyTokens
    # All manual searches use the same ledger actor, "home-search".
    $config.PUBLIC_AUTHOR_DAILY_BUDGET_TOKENS = $config.PUBLIC_DAILY_BUDGET_TOKENS
    if ($DiscussionAnalysis) {
        # Public comments need an independent opt-in, including on old threads.
        $config.SYMBIA_LOCAL_DISCUSSION_ANALYSIS = 'on'
        $config.PUBLIC_DISCUSSION_BUDGET_TOKENS = $config.PUBLIC_BUDGET_TOKENS
    }
    if ($PostAnalysis) {
        $config.SYMBIA_LOCAL_POST_ANALYSIS = 'on'
        # Search and post analysis share the public ledger. When search can
        # consume the full pool, give each stage an explicit sub-limit.
        foreach ($stage in @('EXTRACT','FIRST','EXTRA','BACKFILL','REASSESS')) {
            $config["PUBLIC_${stage}_BUDGET_TOKENS"] = $config.PUBLIC_BUDGET_TOKENS
        }
    }
    return $config
}

function Invoke-LocalDev {
    $common = git rev-parse --path-format=absolute --git-common-dir
    $modelArgs = @{}
    $env:SYMBIA_LOCAL_INFERENCE = 'off'
    $env:SYMBIA_LOCAL_POST_ANALYSIS = 'off'
    $env:SYMBIA_LOCAL_DISCUSSION_ANALYSIS = 'off'
    if ($PostAnalysis -and !$LiveModel) { throw 'Use -PostAnalysis with -LiveModel.' }
    if ($DiscussionAnalysis -and !$LiveModel) { throw 'Use -DiscussionAnalysis with -LiveModel.' }
    if ($PostId -and $Action -notin @('AnalyzePosts','UpgradePostAnalysis')) { throw 'Use -PostId with AnalyzePosts or UpgradePostAnalysis.' }
    if ($LiveModel) {
        if ($Action -notin @('Start','Restart')) { throw 'Use -LiveModel with Start or Restart only.' }
        $modelArgs.Environment = Get-LocalInferenceEnvironment $common
    }
    $locations = @("$root\.data", "$(Split-Path $common -Parent)\.data")
    $pg = $env:SYMBIA_LOCAL_PG_BIN
    $vips = $env:SYMBIA_VIPS_LIBRARY
    foreach ($dir in $locations) {
        $bin = "$dir\pg17\node_modules\@embedded-postgres\windows-x64\native\bin"
        if (!$pg -and (Test-Path "$bin\pg_ctl.exe")) { $pg = $bin }
        $dll = "$dir\libvips-win64\lib\libvips-42.dll"
        if (!$vips -and (Test-Path $dll)) { $vips = $dll }
    }
    if (!$pg) { $pg = Split-Path (Get-Command pg_ctl.exe).Source -Parent }
    $control = "$pg\pg_ctl.exe"
    $running = Get-LocalWebProcess
    $dbRunning = $false
    if (Test-Path "$database\PG_VERSION") {
        & $control status -D $database *> $null
        $dbRunning = $LASTEXITCODE -eq 0
    }
    if ($Action -eq 'Status') {
        $ready = Test-LocalWeb
        Write-Output "PostgreSQL running: $dbRunning. Web ready: $ready. $web/"
        if ($ready -and $running) {
            $state = Invoke-RestMethod "$web/api/v1/state" -TimeoutSec 5
            if ($state.localSearchModel) { Write-Output "Manual inference: $($state.localSearchModel). Public post analysis: $($state.localPostAnalysis). Discussion summaries: $($state.discussionAnalysis). Personal automation: demo." }
            else { Write-Output 'Demo models only.' }
        }
        return
    }
    if ($Action -in @('AnalyzePosts','UpgradePostAnalysis','AnalysisStatus')) {
        if (!$dbRunning) { throw 'Local database is not running.' }
        if ($Action -ne 'AnalysisStatus' -and (!$running -or !(Test-LocalWeb) -or
            !(Invoke-RestMethod "$web/api/v1/state" -TimeoutSec 5).localPostAnalysis)) {
            throw 'Restart with -LiveModel -PostAnalysis before queuing published test posts.'
        }
        $env:SYMBIA_LOCAL_PASSWORD = [IO.File]::ReadAllText($passwordFile).Trim()
        $params = @(switch ($Action) {
            'AnalyzePosts' { '--analyze-posts' }
            'UpgradePostAnalysis' { '--upgrade-post-analysis' }
            'AnalysisStatus' { '--analysis-status' }
        })
        if ($PostId) { $params += $PostId }
        & "$root\target\debug\examples\local-db.exe" @params
        if ($LASTEXITCODE) { throw 'Could not inspect or enqueue local posts.' }
        if ($Action -ne 'AnalysisStatus') { Invoke-RestMethod "$web/api/v1/state" -TimeoutSec 5 | Out-Null }
        return
    }
    if ($running -and $Action -ne 'Test') {
        if ($Action -eq 'Start') {
            if (!(Test-LocalWeb)) { throw 'The local server is not ready. See .data/local-dev/server.err.log' }
            $state = Invoke-RestMethod "$web/api/v1/state" -TimeoutSec 5
            if (($LiveModel -and !$state.localSearchModel) -or ($PostAnalysis -and !$state.localPostAnalysis) -or
                ($DiscussionAnalysis -and !$state.discussionAnalysis)) {
                throw 'Use Restart to change the running local model configuration.'
            }
            Write-Output "Already running at $web/"
            return
        }
        if ($Action -eq 'Stop') {
            $running | Stop-Process
            $running | ForEach-Object { $_.WaitForExit(5000) | Out-Null }
        }
    }
    if ($Action -eq 'Stop') {
        if ($dbRunning) {
            & $control stop -D $database -m fast -w
            if ($LASTEXITCODE) { throw 'Could not stop the local database.' }
        }
        return
    }
    if (!$vips -or !(Test-Path $vips)) { throw 'Set SYMBIA_VIPS_LIBRARY to libvips 8.18.8.' }
    if ($Action -in 'Start','Restart') {
        & "$PSScriptRoot\nsh.ps1" PackageWeb
    }
    cargo build --locked --quiet -p symbia-server --bin symbia-server --example local-db
    if ($LASTEXITCODE) { throw 'Cannot compile the local server.' }
    if ($running -and $Action -eq 'Restart') {
        $running | Stop-Process
        $running | ForEach-Object { $_.WaitForExit(5000) | Out-Null }
    }
    New-Item -ItemType Directory -Force -Path $local | Out-Null
    if (!(Test-Path "$database\PG_VERSION")) {
        if (!(Test-Path $passwordFile)) {
            [IO.File]::WriteAllText($passwordFile, [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))
        }
        & "$pg\initdb.exe" -D $database -U symbia_dev --auth=scram-sha-256 "--pwfile=$passwordFile" --encoding=UTF8 --locale=C
        if ($LASTEXITCODE) { throw 'Cannot initialize the local cluster.' }
    }
    if (!$dbRunning) {
        # Redirect the service separately from a calling shell's output pipe.
        $options = "start -D ""$database"" -l ""$local\postgres.log"" -o ""-h 127.0.0.1 -p 55437 -c shared_buffers=32MB"" -w"
        $startup = Start-Process -FilePath $control -ArgumentList $options -WindowStyle Hidden -PassThru -RedirectStandardOutput "$local\startup.log" -RedirectStandardError "$local\startup.err.log"
        $startup.WaitForExit()
        if ($startup.ExitCode) { throw 'Cannot start PostgreSQL. See .data/local-dev/postgres.log' }
    }
    $env:SYMBIA_LOCAL_PASSWORD = [IO.File]::ReadAllText($passwordFile).Trim()
    if ($Action -eq 'Test') {
        & "$root\target\debug\examples\local-db.exe" --test-db
        if ($LASTEXITCODE) { throw 'Cannot prepare the isolated HTTP test database.' }
        $env:TEST_DATABASE_URL = "postgres://symbia_dev:$($env:SYMBIA_LOCAL_PASSWORD)@127.0.0.1:55437/symbia_local_test"
        # Each HTTP test starts a separate server and connection pool.
        cargo test --locked --quiet -p symbia-server --test native_session --test home_author --test home_social --test home_profile --test home_composer --test home_claims --test home_tasks --test home_collection --test home_admin -- --ignored --test-threads=1
        if ($LASTEXITCODE) { throw 'Community workspace tests failed.' }
        cargo test --locked --quiet -p symbia-server --test http -- --ignored --test-threads=1
        if ($LASTEXITCODE) { throw 'Community HTTP tests failed.' }
        cargo test --locked --quiet -p symbia-server --lib -- --ignored --test-threads=1 home_insights::tests home_knowledge:: home_author::tests jobs::tests
        if ($LASTEXITCODE) { throw 'Personal knowledge or background worker tests failed.' }
        cargo test --locked --quiet -p symbia-personal --lib -- --ignored --test-threads=1 automation_and_private_question
        if ($LASTEXITCODE) { throw 'Automation review tests failed.' }
        return
    }
    & "$root\target\debug\examples\local-db.exe"
    if ($LASTEXITCODE) { throw 'Local database setup failed.' }
    $env:SYMBIA_DEMO_DATABASE_URL = "postgres://symbia_dev:$($env:SYMBIA_LOCAL_PASSWORD)@127.0.0.1:55437/symbia_local_dev"
    $env:SYMBIA_VIPS_LIBRARY = $vips
    $env:PORT = '4174'
    $env:SYMBIA_NSH_DIR = Join-Path $root 'target\nsh-package\Symbia'
    $env:PUBLIC_BUDGET_UNIT = 'tokens'
    $env:PUBLIC_BUDGET_TOKENS = '1000000'
    $env:PUBLIC_ANSWER_BUDGET_TOKENS = '250000'
    $env:PUBLIC_WORKER = 'wake'
    $env:PERSONAL_AUTOMATION = 'wake'
    # Run a copy so cargo and other tests can rebuild while this window is open.
    Copy-Item -LiteralPath "$root\target\debug\symbia-server.exe" -Destination $binary -Force
    $service = Start-Process -FilePath $binary -ArgumentList '--demo' -WindowStyle Hidden -PassThru -WorkingDirectory $root -RedirectStandardOutput "$local\server.log" -RedirectStandardError "$local\server.err.log" @modelArgs
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Milliseconds 200
        if ($service.HasExited) { break }
        if (Test-LocalWeb) {
            Write-Output "Symbia ready at $web/"
            if ($LiveModel) { Write-Output "Manual inference enabled. Public post analysis: $PostAnalysis. Discussion summaries: $DiscussionAnalysis. Personal automation: demo." }
            return
        }
    }
    throw 'Server startup failed. See .data/local-dev/server.err.log'
}

$previous = @{}
foreach ($key in @('TEST_DATABASE_URL','SYMBIA_LOCAL_PASSWORD','SYMBIA_DEMO_DATABASE_URL','SYMBIA_VIPS_LIBRARY','PORT','SYMBIA_LOCAL_INFERENCE','SYMBIA_LOCAL_POST_ANALYSIS',
        'SYMBIA_LOCAL_DISCUSSION_ANALYSIS','SYMBIA_NSH_DIR','PUBLIC_BUDGET_UNIT','PUBLIC_BUDGET_TOKENS',
        'PUBLIC_ANSWER_BUDGET_TOKENS','PUBLIC_WORKER','PERSONAL_AUTOMATION')) {
    $previous[$key] = [Environment]::GetEnvironmentVariable($key)
}
Push-Location $root
try { Invoke-LocalDev } finally {
    Pop-Location
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key]) }
}
