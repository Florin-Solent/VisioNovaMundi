[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

# Private Journey preview: Astro dev server on 127.0.0.1:4323 plus a loopback-only
# media server on 127.0.0.1:4331 that serves Florin's own photographs, video stills
# and clips from the private register. Nothing here is deployed or committed.
$repo = Split-Path -Parent $PSScriptRoot
$nodeHome = 'C:\workspace\Runtimes\node-v22.23.5-win-arm64'
$node = Join-Path $nodeHome 'node.exe'
$mediaScript = Join-Path $repo 'scripts\private-journey-media-server.mjs'
$astroCli = Join-Path $repo 'node_modules\astro\bin\astro.mjs'
$register = Join-Path $repo 'output\private-preview-runtime\claude-v6\register.json'
$mediaRoot = Join-Path (Split-Path -Parent $register) 'media'
$originalsRoot = 'C:\workspace\VNM-Journey-V3\work\personal-restoration\originals'
$logRoot = Join-Path $env:TEMP 'VNM-Journey-V3-private-preview'
$mediaLog = Join-Path $logRoot 'media-server.out.log'
$mediaErrorLog = Join-Path $logRoot 'media-server.err.log'
$siteLog = Join-Path $logRoot 'astro-dev.out.log'
$siteErrorLog = Join-Path $logRoot 'astro-dev.err.log'
$siteUrl = 'http://127.0.0.1:4323/journey/'
$siteOrigin = 'http://127.0.0.1:4323'
$mediaHealthUrl = 'http://127.0.0.1:4331/healthz'

foreach ($required in @($node, $mediaScript, $astroCli, $register, $mediaRoot, $originalsRoot)) {
  if (!(Test-Path -LiteralPath $required)) { throw "Required preview file not found: $required" }
}
$runtime = (& $node -p 'JSON.stringify({version:process.version,arch:process.arch})' | ConvertFrom-Json)
if ($runtime.version -ne 'v22.23.5') { throw "Unexpected Node runtime: $($runtime | ConvertTo-Json -Compress)" }

# Integrity: every file named in the register must exist in the private media folder.
$registerData = Get-Content -LiteralPath $register -Raw -Encoding UTF8 | ConvertFrom-Json
$files = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$cardCount = 0
foreach ($card in @($registerData.PSObject.Properties)) {
  $cardCount++
  foreach ($photo in @($card.Value.photos) + @($card.Value.support)) { if ($photo) { [void]$files.Add([string]$photo.file) } }
  foreach ($video in @($card.Value.videos)) { if ($video) { [void]$files.Add([string]$video.file); [void]$files.Add([string]$video.poster) } }
}
function Get-MediaPath($name) { if ($name -match '^v-(\d+)\.mp4$') { return Join-Path $originalsRoot "$($Matches[1]).mp4" } return Join-Path $mediaRoot $name }
$missing = @($files | Where-Object { !(Test-Path -LiteralPath (Get-MediaPath $_) -PathType Leaf) })
if ($missing.Count) { throw "Private media folder is missing $($missing.Count) registered files; first missing: $($missing[0])." }

New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
function Get-Health($uri) { try { return Invoke-RestMethod -Uri $uri -TimeoutSec 2 } catch { return $null } }
function Test-Port($port) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try { $task = $client.ConnectAsync('127.0.0.1', $port); return $task.Wait(500) -and $client.Connected }
  catch { return $false } finally { $client.Dispose() }
}
function Wait-For($condition, $timeoutSeconds, $description) {
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  while ((Get-Date) -lt $deadline) { $result = & $condition; if ($result) { return $result }; Start-Sleep -Milliseconds 350 }
  throw "Timed out waiting for $description. Check logs in $logRoot"
}

$startedMedia = $false; $startedSite = $false; $mediaProcessId = $null; $siteProcessId = $null
$environmentNames = @('VNM_PRIVATE_MEDIA_REGISTER','VNM_PRIVATE_MEDIA_ORIGINALS','VNM_PRIVATE_JOURNEY_PREVIEW','VNM_PRIVATE_MEDIA_PORT','VNM_PRIVATE_EXTRA_CHAPTERS')
$oldEnvironment = @{}
foreach ($name in $environmentNames) { $oldEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
  $env:VNM_PRIVATE_MEDIA_PORT = '4331'
  $env:VNM_PRIVATE_EXTRA_CHAPTERS = (Resolve-Path -LiteralPath (Join-Path (Split-Path -Parent $register) 'extra-chapters.json')).Path
  $env:VNM_PRIVATE_MEDIA_REGISTER = (Resolve-Path -LiteralPath $register).Path
  $env:VNM_PRIVATE_MEDIA_ORIGINALS = (Resolve-Path -LiteralPath $originalsRoot).Path
  $mediaHealth = Get-Health $mediaHealthUrl
  if ($mediaHealth -and $mediaHealth.files -ne $files.Count) {
    throw "A different media server is running on 4331 ($($mediaHealth.files) files, expected $($files.Count)). Stop it and run this launcher again."
  }
  if (!$mediaHealth) {
    if (Test-Port 4331) { throw 'Port 4331 is occupied by a service that is not the Journey media server.' }
    $media = Start-Process -FilePath $node -ArgumentList @($mediaScript) -WorkingDirectory $repo -WindowStyle Hidden -PassThru -RedirectStandardOutput $mediaLog -RedirectStandardError $mediaErrorLog
    $mediaProcessId = $media.Id; $startedMedia = $true
    $mediaHealth = Wait-For { Get-Health $mediaHealthUrl } 15 'private media server on 127.0.0.1:4331'
  }
  if ($mediaHealth.service -ne 'private-journey-media' -or $mediaHealth.private -ne $true -or $mediaHealth.host -ne '127.0.0.1') {
    throw 'Port 4331 did not identify itself as the private Journey media server.'
  }

  $siteResponse = $null
  try { $siteResponse = Invoke-WebRequest -UseBasicParsing -Uri $siteUrl -TimeoutSec 15 } catch { $siteResponse = $null }
  if (!$siteResponse) {
    if (Test-Port 4323) { throw 'Port 4323 is occupied by a service that did not return the Journey page.' }
    $env:VNM_PRIVATE_JOURNEY_PREVIEW = '1'
    $site = Start-Process -FilePath $node -ArgumentList @($astroCli, 'dev', '--host', '127.0.0.1', '--port', '4323', '--strictPort') -WorkingDirectory $repo -WindowStyle Hidden -PassThru -RedirectStandardOutput $siteLog -RedirectStandardError $siteErrorLog
    $siteProcessId = $site.Id; $startedSite = $true
    $siteDeadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $siteDeadline) {
      try { $siteResponse = Invoke-WebRequest -UseBasicParsing -Uri $siteUrl -TimeoutSec 20 } catch { $siteResponse = $null }
      if ($siteResponse -and [string]$siteResponse.Content -match 'data-journey-documentary') { break }
      Start-Sleep -Milliseconds 500
    }
  }
  $html = [string]$siteResponse.Content
  if ($html -notmatch 'data-journey-documentary') { throw 'Port 4323 did not return the Journey documentary page.' }
  if ($html -match 'http://127\.0\.0\.1:4331/') { throw 'A direct private media URL appeared in page markup instead of the same-origin proxy route.' }
  if ($html -match 'Illustrative photograph|illustrative image') { throw 'Illustrative labelling appeared in the documentary.' }
  $cards = [regex]::Matches($html, 'class="destination-card').Count
  $privateReferences = [regex]::Matches($html, '/review-media/').Count
  if ($cards -lt 117) { throw "Expected at least 117 destination-year cards; found $cards." }
  if ($privateReferences -lt 1) { throw 'The preview page did not reference any private media.' }

  Add-Type -AssemblyName System.Net.Http
  $http = [System.Net.Http.HttpClient]::new()
  try {
    $http.DefaultRequestHeaders.Add('Origin', $siteOrigin)
    foreach ($filename in $files) {
      $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Head, "$siteOrigin/review-media/$filename")
      $response = $http.SendAsync($request).GetAwaiter().GetResult()
      if (!$response.IsSuccessStatusCode) { throw "Private media proxy failed for $filename (HTTP $([int]$response.StatusCode))." }
      $response.Dispose()
    }
    $blocked = $http.GetAsync("$siteOrigin/review-media/not-allowlisted.jpg").GetAwaiter().GetResult()
    if ([int]$blocked.StatusCode -ne 404) { throw 'The media server did not reject a non-allowlisted file.' }
    $blocked.Dispose()
  } finally { $http.Dispose() }

  Write-Output 'Private Journey preview is ready:'
  Write-Output "  Website: $siteUrl"
  Write-Output "  Private media: $($files.Count) files for $cardCount destination-years (loopback only, all reachable through the same-origin proxy)"
  Write-Output "  Page: $cards destination-year cards, $privateReferences private media references"
  if (!$startedSite -and !$startedMedia) { Write-Output 'Both local services were already running and were reused.' }
  else {
    Write-Output 'Keep this window open. Press Ctrl+C here to stop the services it started.'
    while ($true) {
      if ($startedSite -and !(Test-Port 4323)) { throw 'The Journey preview server stopped unexpectedly.' }
      if ($startedMedia -and !(Test-Port 4331)) { throw 'The private media server stopped unexpectedly.' }
      Start-Sleep -Seconds 2
    }
  }
} catch {
  if ($startedSite -and $siteProcessId) { Stop-Process -Id $siteProcessId -Force -ErrorAction SilentlyContinue }
  if ($startedMedia -and $mediaProcessId) { Stop-Process -Id $mediaProcessId -Force -ErrorAction SilentlyContinue }
  throw
} finally {
  foreach ($name in $environmentNames) { [Environment]::SetEnvironmentVariable($name, $oldEnvironment[$name], 'Process') }
}
