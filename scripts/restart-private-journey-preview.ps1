[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
# Stops only the Journey preview services of this repository (Astro dev on 4323,
# private media server on 4331), then starts them again with the standard launcher.
$repo = Split-Path -Parent $PSScriptRoot
foreach ($port in 4323, 4331) {
  $owners = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($processId in $owners) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    $commandLine = [string]$process.CommandLine
    $isJourney = $process.Name -eq 'node.exe' -and ($commandLine -match 'private-journey-media-server\.mjs' -or $commandLine -match 'astro\.mjs"?\s+dev')
    if ($isJourney) {
      Write-Output "Stopping Journey preview service on port $port (process $processId)."
      Stop-Process -Id $processId -Force
    } else {
      throw "Port $port is used by another program ($($process.Name), process $processId). It was left running; close it and try again."
    }
  }
}
Start-Sleep -Seconds 1
& (Join-Path $PSScriptRoot 'start-private-journey-preview.ps1')
