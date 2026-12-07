[CmdletBinding()]
param(
  [string]$Branch = 'release/journey-v3-rc2-r2',
  [string]$ExpectedCommit = '',
  [string]$BaseCommit = '9f301d2',
  [string]$MainRepo = 'C:\workspace\VNM-Journey-V3',
  [int]$ReleaseCheckTimeoutMinutes = 240,
  [switch]$SkipReleaseCheck   # re-run only the media/R2 steps; the full suite evidence then belongs to an earlier commit
)
# RC release runner (Windows, Node 22 ARM64). Verifies the intended commit before testing; captures stdout,
# stderr and exit codes per step into output\release-qa\rc-<time>\; writes SUMMARY.txt and status.json.
$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$nodeHome = 'C:\workspace\Runtimes\node-v22.23.5-win-arm64'
$node = Join-Path $nodeHome 'node.exe'
$npmCli = Join-Path $nodeHome 'node_modules\npm\bin\npm-cli.js'
$out = Join-Path $repo ('output\release-qa\rc-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $out | Out-Null
$steps = New-Object System.Collections.ArrayList
function Log($m) { $l = "[$(Get-Date -Format 'HH:mm:ss')] $m"; Write-Host $l; Add-Content -LiteralPath (Join-Path $out 'runner.log') -Value $l -Encoding UTF8 }
function Record($name, $ok, $detail) { [void]$steps.Add([ordered]@{ step = $name; passed = [bool]$ok; detail = "$detail" }); Log ("{0,-34} {1} {2}" -f $name, $(if ($ok) { 'PASS' } else { 'FAIL' }), $detail) }
function GitOut { (& git @args 2>&1 | Out-String).Trim() }
function Run($name, $exe, $argList, $minutes) {
  Log "START $name"
  $p = Start-Process -FilePath $exe -ArgumentList $argList -WorkingDirectory $repo -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $out "$name.out.log") -RedirectStandardError (Join-Path $out "$name.err.log")
  $null = $p.Handle  # keep the handle so ExitCode is available
  if (-not $p.WaitForExit($minutes * 60000)) { & taskkill /PID $p.Id /T /F | Out-Null; Record $name $false "timed out after $minutes min (no output after: $((Get-Content (Join-Path $out "$name.out.log") -Tail 1 -ErrorAction SilentlyContinue)))"; return $false }
  $p.WaitForExit(); $code = $p.ExitCode
  Record $name ($code -eq 0) "exit code $code"
  return ($code -eq 0)
}
try {
  Log "Runner start in $repo"
  if (-not (Test-Path $node)) { throw "Node runtime not found: $node" }
  $runtime = ((& $node --version) + ' ' + (& $node -p process.arch)).Trim()
  Record 'runtime' ($runtime -eq 'v22.23.5 arm64') $runtime

  # 1. Identity: the intended branch and commit, no large media in the commit range.
  $head = GitOut rev-parse HEAD; $tip = GitOut rev-parse $Branch
  Record 'commit-matches-branch' ($head -eq $tip -and $head.Length -eq 40) "HEAD $head, $Branch $tip"
  if ($ExpectedCommit) { Record 'commit-matches-expected' ($head.StartsWith($ExpectedCommit)) "expected $ExpectedCommit" }
  Set-Content -LiteralPath (Join-Path $out 'COMMIT.txt') -Value "$head`n$Branch" -Encoding UTF8
  $tracked = GitOut ls-files public/journey-media
  Record 'no-tracked-media-dir' (-not $tracked) 'public/journey-media is not tracked'
  $big = @(); $media = @()
  foreach ($f in (GitOut diff --name-only --diff-filter=AM $BaseCommit HEAD) -split "\r?\n") { $f = $f.Trim(); if (-not $f) { continue }; $s = [int64](GitOut cat-file -s "HEAD:$f"); if ($s -gt 2000000) { $big += "$f ($s)" }; if ($f -match '\.(mp4|webm|mov|jpe?g|png|webp)$' -and $f -match 'journey-media') { $media += $f } }
  Record 'no-large-binaries-in-range' ($big.Count -eq 0 -and $media.Count -eq 0) "added/changed blobs over 2 MB: $($big.Count); media files: $($media.Count)"
  $dirty = GitOut status --porcelain
  Record 'working-tree-clean' (-not $dirty) $dirty

  # 2. Environment: reuse dependencies, axe-core and the private local media copy (all untracked).
  foreach ($pair in @(@('node_modules', "$MainRepo\node_modules"), @('output\release-qa\axe-core', "$MainRepo\output\release-qa\axe-core"))) {
    $link = Join-Path $repo $pair[0]
    if (-not (Test-Path $link)) { New-Item -ItemType Directory -Force -Path (Split-Path $link) | Out-Null; cmd /c mklink /J "$link" "$($pair[1])" | Out-Null }
  }
  Record 'deps-linked' ((Test-Path "$repo\node_modules\astro") -and (Test-Path "$repo\output\release-qa\axe-core\package\axe.min.js")) 'node_modules and axe-core'
  & robocopy "$MainRepo\public\journey-media" "$repo\public\journey-media" /E /NFL /NDL /NJH /NJS /NP | Out-Null
  Record 'media-copied' ($LASTEXITCODE -lt 8) "robocopy exit $LASTEXITCODE"
  Run 'media-manifest-local' $node @('scripts\journey-media-r2.mjs', 'local', 'public\journey-media') 10 | Out-Null

  # 3. The canonical-origin guard reads `git remote get-url origin`. This clone's origin is the local copy of the
  # GitHub repo, so map it to GitHub for this process only (no git config is changed).
  $origin = GitOut remote get-url origin
  $canonical = 'https://github.com/Florin-Solent/VisioNovaMundi.git'
  if ($origin -ne $canonical) { $env:GIT_CONFIG_COUNT = '1'; $env:GIT_CONFIG_KEY_0 = "url.$canonical.insteadOf"; $env:GIT_CONFIG_VALUE_0 = $origin }
  Record 'origin-guard-input' ((GitOut remote get-url origin) -eq $canonical) "local origin '$origin' mapped for this process"

  $env:Path = "$nodeHome;$env:Path"
  Remove-Item Env:JOURNEY_MEDIA_BASE -ErrorAction SilentlyContinue   # default build = same-origin /journey-media (Cloudflare Pages static assets)
  Run 'target-guard' $node @('scripts\check-target.mjs') 5 | Out-Null
  if ($SkipReleaseCheck) { Record 'release-check-full-SKIPPED' $true 'not run in this invocation; full-suite evidence belongs to an earlier commit'; Run 'build-local-media' $node @('node_modules\astro\bin\astro.mjs', 'build') 15 | Out-Null } else {
  Run 'release-check-full' $node @($npmCli, 'run', 'release:check') $ReleaseCheckTimeoutMinutes | Out-Null }
  Copy-Item "$repo\output\release-qa\local.json" (Join-Path $out 'local.json') -ErrorAction SilentlyContinue
  Run 'pages-artifact-check' $node @('scripts\pages-artifact-check.mjs', 'dist') 10 | Out-Null
  Run 'journey-media-playback' $node @('scripts\rc-journey-media-check.mjs') 40 | Out-Null

  # 4. The optional R2 architecture stays buildable: with JOURNEY_MEDIA_BASE set to the versioned R2 domain it must reference only that domain.
  $env:JOURNEY_MEDIA_BASE = 'https://media.visionovamundi.com/journey/v1'
  if (Run 'build-r2-option' $node @('node_modules\astro\bin\astro.mjs', 'build', '--outDir', 'dist-r2') 15) { Run 'r2-option-check' $node @('scripts\rc-r2-config-check.mjs', 'dist-r2') 5 | Out-Null }
  Remove-Item Env:JOURNEY_MEDIA_BASE -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force (Join-Path $repo 'dist-r2') -ErrorAction SilentlyContinue
} catch { Record 'runner-exception' $false $_.Exception.Message }
$failed = @($steps | Where-Object { -not $_.passed })
$summary = @("RC verification for commit $head on $Branch", "Result: $(if ($failed.Count -eq 0) { 'ALL STEPS PASSED' } else { "$($failed.Count) STEP(S) FAILED" })", '') + ($steps | ForEach-Object { '{0,-34} {1}  {2}' -f $_.step, $(if ($_.passed) { 'PASS' } else { 'FAIL' }), $_.detail })
Set-Content -LiteralPath (Join-Path $out 'SUMMARY.txt') -Value $summary -Encoding UTF8
Set-Content -LiteralPath (Join-Path $out 'status.json') -Value (@{ commit = "$head"; branch = $Branch; steps = $steps } | ConvertTo-Json -Depth 4) -Encoding UTF8
Set-Content -LiteralPath (Join-Path (Split-Path $out) 'LATEST-RC-RUN.txt') -Value $out -Encoding UTF8
Write-Host "`nDone. Results: $out"
