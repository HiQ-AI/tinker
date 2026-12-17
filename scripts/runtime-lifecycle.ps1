# Native Windows lifecycle, adapted from the LCA expert's existing helper.
param([Parameter(ValueFromRemainingArguments = $true)][string[]] $CliArguments)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('hiq-editor-lifecycle-' + [guid]::NewGuid().ToString('N'))
if ($MyInvocation.MyCommand.Name -eq 'runtime-lifecycle.ps1') { [Console]::Error.WriteLine('hiq-editor 已改名 tinker') }
$exitCode = 1
$sidecarLinked = $false
try {
    $privateBin = Get-Item -LiteralPath $PSScriptRoot
    if ($privateBin.LinkType -eq 'Junction') { $privateBin = Get-Item -LiteralPath $privateBin.Target[0] }
    $bundleDirectory = Get-Item -LiteralPath (Split-Path -Parent $privateBin.FullName)
    if ($bundleDirectory.LinkType -eq 'Junction') { $bundleDirectory = Get-Item -LiteralPath $bundleDirectory.Target[0] }
    $bin = Join-Path $temporary 'bin'
    [IO.Directory]::CreateDirectory($bin) | Out-Null
    $executable = Join-Path $bin 'tinker.exe'
    Copy-Item -LiteralPath (Join-Path $privateBin.FullName 'tinker.exe') -Destination $executable
    New-Item -ItemType Junction -Path (Join-Path $temporary 'app') -Value (Join-Path $bundleDirectory.FullName 'app') | Out-Null
    $sidecarLinked = $true
    & $executable @CliArguments
    $exitCode = $LASTEXITCODE
} catch {
    Write-Error $_ -ErrorAction Continue
} finally {
    if ($sidecarLinked) { [IO.Directory]::Delete((Join-Path $temporary 'app')) }
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Recurse -Force }
}
exit $exitCode
