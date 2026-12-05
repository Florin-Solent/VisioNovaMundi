[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$nodeHome = 'C:\workspace\Runtimes\node-v22.23.5-win-arm64'
$node = Join-Path $nodeHome 'node.exe'
$mediaScript = Join-Path $repo 'scripts\private-journey-media-server.mjs'
$astroCli = Join-Path $repo 'node_modules\astro\bin\astro.mjs'
$mediaRoot = Join-Path $repo 'output\private-preview-runtime\Founder-travel-archive\v3-review\journey-v3-private-photo-preview\images'
$manifest = Join-Path (Split-Path -Parent $mediaRoot) 'manifest.json'
$logRoot = Join-Path $env:TEMP 'VNM-Journey-V3-private-preview'
$mediaLog = Join-Path $logRoot 'media-server.out.log'
$mediaErrorLog = Join-Path $logRoot 'media-server.err.log'
$siteLog = Join-Path $logRoot 'astro-dev.out.log'
$siteErrorLog = Join-Path $logRoot 'astro-dev.err.log'
$siteUrl = 'http://127.0.0.1:4323/journey/'
$siteOrigin = 'http://127.0.0.1:4323'
$mediaHealthUrl = 'http://127.0.0.1:4331/healthz'

if (!(Test-Path -LiteralPath $node)) { throw "Verified Node runtime not found: $node" }
if (!(Test-Path -LiteralPath $mediaScript)) { throw "Private media server script not found: $mediaScript" }
if (!(Test-Path -LiteralPath $astroCli)) { throw "Astro dependency cache not present: $astroCli" }
if (!(Test-Path -LiteralPath $manifest)) { throw "Recovered private photo manifest not found: $manifest" }
if (!(Test-Path -LiteralPath $mediaRoot)) { throw "Recovered private photo directory not found: $mediaRoot" }
$runtime = (& $node -p 'JSON.stringify({version:process.version,arch:process.arch})' | ConvertFrom-Json)
if ($runtime.version -ne 'v22.23.5' -or $runtime.arch -ne 'arm64') { throw "Unexpected Node runtime: $($runtime | ConvertTo-Json -Compress)" }

$manifestData = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
$manifestGroups = @($manifestData.PSObject.Properties)
if ($manifestGroups.Count -ne 117) { throw "Expected 117 destination-year mappings; found $($manifestGroups.Count)." }
$privateFiles = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$mappingRecords = 0
$galleryCards = 0
foreach ($group in $manifestGroups) {
  $items = @($group.Value)
  if ($items.Count -lt 1) { throw "Destination-year mapping has no primary photo: $($group.Name)" }
  $primary = $items[0]
  if ($primary.role -ne 'Recommended primary' -and $primary.recommendationRole -ne 'Recommended primary') {
    throw "The first selected photo is not the approved primary for $($group.Name)."
  }
  if ($items.Count -gt 1) { $galleryCards++ }
  foreach ($item in $items) {
    $mappingRecords++
    $match = [regex]::Match([string]$item.src, '^http://127\.0\.0\.1:4331/images/([a-f0-9]{20}\.(?:jpe?g|png|webp))$', 'IgnoreCase')
    if (!$match.Success) { continue }
    [void]$privateFiles.Add($match.Groups[1].Value)
  }
}
if ($mappingRecords -ne 273) { throw "Expected 273 approved photo mappings; found $mappingRecords." }
if ($privateFiles.Count -ne 213) { throw "Expected 213 unique private photo files; found $($privateFiles.Count)." }
$missingFiles = @($privateFiles | Where-Object { !(Test-Path -LiteralPath (Join-Path $mediaRoot $_) -PathType Leaf) })
if ($missingFiles.Count) { throw "Private media assembly is missing $($missingFiles.Count) manifest files; first missing: $($missingFiles[0])." }

New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
function Get-Health($uri) { try { return Invoke-RestMethod -Uri $uri -TimeoutSec 2 } catch { return $null } }
function Test-Port($port) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try { $task = $client.ConnectAsync('127.0.0.1', $port); return $task.Wait(500) -and $client.Connected }
  catch { return $false } finally { $client.Dispose() }
}
function Wait-For($condition, $timeoutSeconds, $description) {
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $result = & $condition
    if ($result) { return $result }
    Start-Sleep -Milliseconds 350
  }
  throw "Timed out waiting for $description. Check logs in $logRoot"
}

$startedMedia = $false
$startedSite = $false
$mediaProcessId = $null
$siteProcessId = $null
$environmentNames = @('VNM_PRIVATE_JOURNEY_PREVIEW','VNM_PRIVATE_MEDIA_PORT','VNM_PRIVATE_JOURNEY_PHOTO_MANIFEST','VNM_PRIVATE_JOURNEY_PHOTO_DIR')
$oldEnvironment = @{}
foreach ($name in $environmentNames) { $oldEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
  $env:VNM_PRIVATE_MEDIA_PORT = '4331'
  $env:VNM_PRIVATE_JOURNEY_PHOTO_MANIFEST = $manifest
  $env:VNM_PRIVATE_JOURNEY_PHOTO_DIR = $mediaRoot
  $mediaHealth = Get-Health $mediaHealthUrl
  if (!$mediaHealth) {
    if (Test-Port 4331) { throw 'Port 4331 is occupied by a service that is not the verified Journey photo server.' }
    $media = Start-Process -FilePath $node -ArgumentList @($mediaScript) -WorkingDirectory $repo -WindowStyle Hidden -PassThru -RedirectStandardOutput $mediaLog -RedirectStandardError $mediaErrorLog
    $mediaProcessId = $media.Id
    $startedMedia = $true
    $mediaHealth = Wait-For { Get-Health $mediaHealthUrl } 15 'private photo server on 127.0.0.1:4331'
  }
  if ($mediaHealth.service -ne 'private-journey-media' -or $mediaHealth.private -ne $true -or $mediaHealth.host -ne '127.0.0.1' -or $mediaHealth.port -ne 4331 -or $mediaHealth.privatePhotoFiles -ne 213) {
    throw 'Port 4331 did not identify itself as the expected 213-photo loopback server.'
  }

  $siteResponse = $null
  $siteRequestError = ''
  try { $siteResponse = Invoke-WebRequest -UseBasicParsing -Uri $siteUrl -TimeoutSec 15 } catch { $siteRequestError = $_.Exception.Message }
  if (!$siteResponse) {
    if (Test-Port 4323) {
      throw "Port 4323 is occupied by a service that did not return the Journey documentary page: $siteRequestError"
    } else {
      $env:VNM_PRIVATE_JOURNEY_PREVIEW = '1'
      $site = Start-Process -FilePath $node -ArgumentList @($astroCli, 'dev', '--host', '127.0.0.1', '--port', '4323', '--strictPort') -WorkingDirectory $repo -WindowStyle Hidden -PassThru -RedirectStandardOutput $siteLog -RedirectStandardError $siteErrorLog
      $siteProcessId = $site.Id
      $startedSite = $true
      $siteDeadline = (Get-Date).AddSeconds(60)
      while ((Get-Date) -lt $siteDeadline) {
        try { $siteResponse = Invoke-WebRequest -UseBasicParsing -Uri $siteUrl -TimeoutSec 12 } catch { $siteResponse = $null }
        if ($siteResponse -and [string]$siteResponse.Content -match 'data-journey-documentary') { break }
        Start-Sleep -Milliseconds 350
      }
      if (!$siteResponse -or [string]$siteResponse.Content -notmatch 'data-journey-documentary') { throw 'Timed out waiting for the Journey preview page.' }
    }
  }
  $html = [string]$siteResponse.Content
  if ($html -notmatch 'data-journey-documentary') { throw 'Port 4323 did not return the expected Journey documentary page.' }
  if ($html -match 'http://127\.0\.0\.1:4331/images/') { throw 'A direct private media URL appeared in page markup instead of the same-origin proxy route.' }
  $cards = [regex]::Matches($html, 'class="destination-card"').Count
  $images = [regex]::Matches($html, '<img\b').Count
  $privateReferences = [regex]::Matches($html, '/review-media/images/').Count
  if ($cards -ne 117) { throw "Expected 117 destination-year cards in the preview; found $cards." }
  if ($images -ne 274) { throw "Expected 274 image elements in the preview; found $images." }
  if ($privateReferences -ne 522) { throw "Expected 522 private same-origin image URL references; found $privateReferences." }

  foreach ($name in @($environmentNames)) { [Environment]::SetEnvironmentVariable($name, $oldEnvironment[$name], 'Process') }

  Add-Type -AssemblyName System.Net.Http
  $http = [System.Net.Http.HttpClient]::new()
  try {
    $http.DefaultRequestHeaders.Add('Origin', $siteOrigin)
    foreach ($filename in $privateFiles) {
      $response = $http.GetAsync("$siteOrigin/review-media/images/$filename").GetAwaiter().GetResult()
      $contentBytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
      if (!$response.IsSuccessStatusCode -or $response.Content.Headers.ContentType.MediaType -notlike 'image/*' -or $contentBytes.Length -le 0) {
        throw "Private photo proxy failed for $filename (HTTP $([int]$response.StatusCode))."
      }
      $response.Dispose()
    }
    $blocked = $http.GetAsync("$siteOrigin/review-media/images/not-allowlisted.jpg").GetAwaiter().GetResult()
    if ([int]$blocked.StatusCode -ne 404) { throw 'The media server did not reject a non-allowlisted file.' }
    $blocked.Dispose()
  } finally { $http.Dispose() }

  Write-Output 'Recovered private Journey preview is ready:'
  Write-Output "  Website: $siteUrl"
  Write-Output '  Same-origin media: http://127.0.0.1:4323/review-media/images/'
  Write-Output '  Private media server: 127.0.0.1:4331 (213 allowlisted photo files)'
  Write-Output "  Manifest: $($manifestGroups.Count) destination-year groups; $mappingRecords selected image records; $galleryCards cards with gallery options"
  Write-Output "  Preview HTML: $cards destination-year cards, $images image elements, $privateReferences private URL references"
  Write-Output '  Proxy: all 213 unique private photos returned image data; unapproved path rejected'
  if (!$startedSite -and !$startedMedia) { Write-Output 'Both verified local services were reused.' }
  if ($startedSite -or $startedMedia) {
    Write-Output 'This launcher keeps its services alive. Press Ctrl+C here to stop services it started.'
    while ($true) {
      if ($startedSite -and !(Test-Port 4323)) { throw 'The Journey preview server stopped unexpectedly.' }
      if ($startedMedia -and !(Test-Port 4331)) { throw 'The private photo server stopped unexpectedly.' }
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
