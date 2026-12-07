@echo off
rem Read-only inspection of the Cloudflare Pages project (no changes). Logs to output\cf-inspect\<time>.
set "PATH=C:\workspace\Runtimes\node-v22.23.5-win-arm64;%PATH%"
cd /d C:\workspace\VNM-Journey-V3
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set TS=%%i
set "OUT=C:\workspace\VNM-Journey-V3\output\cf-inspect\%TS%"
mkdir "%OUT%"
call npx --yes wrangler whoami > "%OUT%\whoami.log" 2>&1
call npx --yes wrangler pages project list > "%OUT%\project-list.log" 2>&1
call npx --yes wrangler pages deployment list --project-name visionovamundi > "%OUT%\deployments.log" 2>&1
echo done > "%OUT%\DONE.txt"
echo Finished. Logs: %OUT%
pause
