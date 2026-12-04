param(
    [string] $Version,
    [ValidateSet('auto', 'codex', 'claude-code', 'workbuddy', 'both', 'all', 'none')][string] $Agent = 'auto',
    [string] $Directory = (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.local/bin'),
    [string] $InstallRoot = (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.local/share/hiq-editor/runtime'),
    [string] $Source = 'https://download.hiq.earth/cli/hiq-editor',
    [switch] $Yes
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Use native Windows x64 PowerShell.' }
function Assert-Version([string] $Value) {
    if ($Value -notmatch '^\d+\.\d+\.\d+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?$') { throw 'Invalid release version.' }
}
function Download([string] $Uri, [string] $Destination) { Invoke-WebRequest -Uri $Uri -OutFile $Destination -UseBasicParsing -TimeoutSec 300 }
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('hiq-editor-install-' + [guid]::NewGuid().ToString('N'))
try {
    [IO.Directory]::CreateDirectory($temporary) | Out-Null
    $Source = $Source.TrimEnd('/')
    if (-not $Version) {
        $latestPath = Join-Path $temporary 'latest.json'
        Download "$Source/latest/latest.json" $latestPath
        $latest = Get-Content -LiteralPath $latestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($latest.schemaVersion -ne 1) { throw 'Unsupported latest release schema.' }
        $Version = $latest.version
    }
    Assert-Version $Version
    $location = "$Source/releases/v$Version"
    $manifestPath = Join-Path $temporary 'release-manifest.json'
    Download "$location/hiq-editor-win32-x64.manifest.json" $manifestPath
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or $manifest.name -cne '@hiq-ai/hiq-editor' -or $manifest.version -cne $Version -or $manifest.platform -cne 'win32-x64') { throw 'Release schema, identity, version or platform differs from request.' }
    if ($manifest.payloadSha256 -notmatch '^[0-9a-f]{64}$' -or $manifest.archive.sha256 -notmatch '^[0-9a-f]{64}$' -or $manifest.archive.bytes -le 0) { throw 'Invalid complete archive receipt.' }
    $rootName = 'hiq-editor-' + $Version + '-' + $manifest.payloadSha256.Substring(0, 12) + '-win32-x64'
    if ($manifest.archive.rootDirectory -cne $rootName -or $manifest.archive.file -cne 'hiq-editor-win32-x64.tar.gz') { throw 'Complete archive identity differs from release receipt.' }
    $archive = Join-Path $temporary $manifest.archive.file
    Download "$location/$($manifest.archive.file)" $archive
    if ((Get-Item -LiteralPath $archive).Length -ne $manifest.archive.bytes -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $manifest.archive.sha256) { throw 'Archive bytes or SHA-256 differ from release receipt.' }
    # Native tar can lose Unicode argv paths under Windows PowerShell. Use its
    # working directory and the already verified ASCII archive name instead.
    Push-Location -LiteralPath $temporary
    try {
        $entries = & tar.exe -tzf $manifest.archive.file
        if ($LASTEXITCODE -ne 0) { throw 'Could not inspect verified archive.' }
        foreach ($entry in $entries) {
            if (($entry -cne $rootName -and -not $entry.StartsWith("$rootName/")) -or ($entry -split '/') -contains '..' -or $entry.Contains('\')) { throw 'Archive entry is outside its complete bundle.' }
        }
        $types = & tar.exe -tvzf $manifest.archive.file
        if ($LASTEXITCODE -ne 0) { throw 'Could not inspect archive entry types.' }
        foreach ($entry in $types) { if (-not ($entry.StartsWith('-') -or $entry.StartsWith('d'))) { throw 'Archive links and special entries are not accepted.' } }
        & tar.exe -xzf $manifest.archive.file
        if ($LASTEXITCODE -ne 0) { throw 'Could not unpack complete archive.' }
    } finally { Pop-Location }
    $launcher = Join-Path $temporary "$rootName/bin/hiq-editor.cmd"
    $arguments = @('install', '--directory', $Directory, '--install-root', $InstallRoot, '--agent', $Agent, '--release-receipt', $manifestPath, '--json')
    if ($Yes) { $arguments += '--yes' }
    & $launcher @arguments
    if ($LASTEXITCODE -ne 0) { throw 'CLI install failed; inspect its structured error above.' }
    Write-Host "Complete package installed. Add $Directory to PATH if needed; open a new host session."
    Write-Host 'Next: run the installed command with doctor --offline, then doctor. Existing credentials are reused; run login only if you need to sign in.'
} finally { Remove-Item -LiteralPath $temporary -Recurse -Force }
