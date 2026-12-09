@echo off
setlocal enabledelayedexpansion
rem Journey V3 RC2 - private R2 activation (founder-authorised 2026-12-07). Keeps the bucket PRIVATE: no custom domain, no r2.dev URL.
rem Steps: login check, create private bucket, upload 505 manifest files, verify remote integrity. Stops at the first failing step.
set "PATH=C:\workspace\Runtimes\node-v22.23.5-win-arm64;%PATH%"
cd /d C:\workspace\VNM-Journey-V3
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set TS=%%i
set "OUT=C:\workspace\VNM-Journey-V3\output\r2-activation\%TS%"
mkdir "%OUT%"
echo R2 activation %TS% > "%OUT%\runner.log"
git rev-parse HEAD >> "%OUT%\runner.log" 2>&1
echo.
echo === 1/4 Cloudflare login check ===
call npx --yes wrangler whoami > "%OUT%\whoami.log" 2>&1
if errorlevel 1 (
  echo Not logged in. A browser window will open: sign in to Cloudflare and click Allow.
  call npx --yes wrangler login
  call npx --yes wrangler whoami > "%OUT%\whoami.log" 2>&1
)
type "%OUT%\whoami.log"
echo [%time%] whoami done >> "%OUT%\runner.log"
echo.
echo === 2/4 Private bucket ===
node scripts\journey-media-r2.mjs bucket --execute > "%OUT%\bucket.log" 2>&1
set RC=!errorlevel!
type "%OUT%\bucket.log"
echo [%time%] bucket exit !RC! >> "%OUT%\runner.log"
if not "!RC!"=="0" goto stop
echo.
echo === 3/4 Upload 505 files to journey/v1/ ===
node scripts\journey-media-r2.mjs upload public\journey-media --execute > "%OUT%\upload.log" 2>&1
set RC=!errorlevel!
type "%OUT%\upload.log"
echo [%time%] upload exit !RC! >> "%OUT%\runner.log"
if not "!RC!"=="0" goto stop
echo.
echo === 4/4 Remote integrity verification ===
node scripts\journey-media-r2.mjs verify-private "%OUT%\dl" > "%OUT%\verify-private.log" 2>&1
set RC=!errorlevel!
type "%OUT%\verify-private.log"
echo [%time%] verify-private exit !RC! >> "%OUT%\runner.log"
:stop
echo.
echo FINISHED with exit code !RC!. Logs: %OUT%
echo [%time%] FINISHED !RC! >> "%OUT%\runner.log"
echo !RC! > "%OUT%\EXIT.txt"
pause
