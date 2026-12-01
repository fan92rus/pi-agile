# release.ps1 - release gate for pi-agile. Thin Windows entry point; all logic lives in
# scripts/release-check.mjs (covered by tests/release-lib.test.mjs and tests/release-check.test.mjs).
#
#   .\release.ps1                     check only; changes nothing. Exit 1 on any red layer.
#   .\release.ps1 -Sync               repair the live copies (Pi install, skill, managed assets), then re-check.
#   .\release.ps1 -Release 0.2.11     verify the release at version X.Y.Z (strict).
#   .\release.ps1 -SkipTests          faster iteration; layers 3 and 6 are skipped. Never for a release.
#
# Exit codes: 0 all layers green, 1 at least one layer failed, 2 the gate itself could not run.
#
# Why a direct call and not Start-Process: on Windows PowerShell 5.1 a Start-Process -PassThru
# handle for a console process can return an empty ExitCode even after WaitForExit(), which turns
# a failed gate into "exit 0". The operator call "& node" sets $LASTEXITCODE to the real code.
# The time limit is enforced inside the gate, where it is reliable.
# Runs on Windows PowerShell 5.1 (no pwsh required): ASCII only, CRLF line endings.

param(
    [switch]$Sync,
    [switch]$SkipTests,
    [string]$Release = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$gate = Join-Path $repo "scripts\release-check.mjs"

if (-not (Test-Path -LiteralPath $gate)) {
    Write-Host "release.ps1: gate script not found: $gate"
    exit 2
}

$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) {
    Write-Host "release.ps1: node is not on PATH"
    exit 2
}

$gateArgs = @($gate)
if ($Sync) { $gateArgs += "--sync" }
if ($SkipTests) { $gateArgs += "--skip-tests" }
if ($Release -ne "") { $gateArgs += @("--release", $Release) }

Write-Host "release.ps1: node $($gateArgs -join ' ')"

Push-Location -LiteralPath $repo
try {
    # The gate reads the repo location from its own file path, so the working directory does not
    # matter for correctness; set it anyway so relative output paths in its log are meaningful.
    & $node.Source @gateArgs
    $code = $LASTEXITCODE
}
finally {
    Pop-Location
}

if ($null -eq $code) { $code = 2 }

if ($Sync -and $code -eq 0) { Write-Host "release.ps1: live copies are in sync with $repo" }
exit $code
