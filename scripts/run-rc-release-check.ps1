[CmdletBinding()] param()
# Runs the full release check on the supported Windows runtime, with Journey media served from the
# local public/journey-media copy (the R2 bucket is not public before release approval).
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$nodeHome = 'C:\workspace\Runtimes\node-v22.23.5-win-arm64'
$env:Path = "$nodeHome;$env:Path"
$env:JOURNEY_MEDIA_BASE = '/journey-media'
$log = Join-Path $repo 'output\release-qa\rc2-windows-run.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
"Commit: $(git rev-parse HEAD)  Started: $(Get-Date -Format o)" | Tee-Object -FilePath $log
$npm = Join-Path $nodeHome 'node_modules\npm\bin\npm-cli.js'
& "$nodeHome\node.exe" $npm run release:check 2>&1 | Tee-Object -FilePath $log -Append
$code = $LASTEXITCODE
if (Test-Path 'dist\journey-media') { & "$nodeHome\node.exe" scripts\journey-media-r2.mjs local dist\journey-media 2>&1 | Tee-Object -FilePath $log -Append }
"release:check exit code: $code  Finished: $(Get-Date -Format o)" | Tee-Object -FilePath $log -Append
Write-Host "`nDone. Log: $log"
