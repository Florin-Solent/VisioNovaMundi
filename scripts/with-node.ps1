param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string] $Task,

  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]] $TaskArguments = @()
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content -LiteralPath (Join-Path $repoRoot '.node-version') -Raw).Trim()
$runtimeName = "node-v$version-win-arm64"
$candidateHomes = [System.Collections.Generic.List[string]]::new()

if ($env:VNM_NODE_HOME) { $candidateHomes.Add($env:VNM_NODE_HOME) }
if ($env:LOCALAPPDATA) { $candidateHomes.Add((Join-Path $env:LOCALAPPDATA "VNM\Runtimes\$runtimeName")) }
$candidateHomes.Add((Join-Path $repoRoot "output\release-qa\runtime\$runtimeName\$runtimeName"))

$hostArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
$wantedArch = if ($hostArch -eq 'Arm64') { 'arm64' } elseif ($hostArch -eq 'X64') { 'x64' } else { $null }
if (-not $wantedArch) { throw "Unsupported Windows host architecture '$hostArch'." }

$selectedHome = $null
$selectedNode = $null
foreach ($runtimeHome in $candidateHomes) {
  $node = Join-Path $runtimeHome 'node.exe'
  if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { continue }
  $probe = & $node -p 'process.version.slice(1)+String.fromCharCode(124)+process.arch' 2>$null
  if ($LASTEXITCODE -eq 0 -and $probe -eq "$version|$wantedArch") {
    $selectedHome = $runtimeHome
    $selectedNode = $node
    break
  }
}

if (-not $selectedNode) {
  $expected = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "VNM\Runtimes\$runtimeName" } else { '%LOCALAPPDATA%\VNM\Runtimes\' + $runtimeName }
  throw "Verified Node.js $version ($wantedArch) was not found. Install the approved runtime under '$expected' or set VNM_NODE_HOME for this process. No download or PATH change was attempted."
}

$npm = Join-Path $selectedHome 'npm.cmd'
if (-not (Test-Path -LiteralPath $npm -PathType Leaf)) { throw "The selected Node runtime has no npm.cmd: $selectedHome" }

$env:PATH = "$selectedHome;$env:PATH"
$env:VNM_NODE_HOME = $selectedHome
$active = & $selectedNode --version
$activeArch = & $selectedNode -p 'process.arch'
$npmVersion = (& $npm --version).Trim()
if ($LASTEXITCODE -ne 0 -or $active -ne "v$version" -or $activeArch -ne $wantedArch -or $npmVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw "Runtime verification failed (Node $active, architecture $activeArch, npm $npmVersion)."
}
Write-Host "Using Node $active ($activeArch), npm $npmVersion from $selectedHome"

$package = Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json
if ($Task -eq 'ci') {
  $npmArgs = @('ci') + $TaskArguments
} else {
  if (@($package.scripts.PSObject.Properties.Name) -notcontains $Task) {
    throw "Unknown npm script '$Task'. Use a script from package.json or the 'ci' command."
  }
  $npmArgs = @('run', $Task)
  if ($TaskArguments.Count -gt 0) { $npmArgs += '--'; $npmArgs += $TaskArguments }
}

Push-Location $repoRoot
try {
  & $npm @npmArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}
