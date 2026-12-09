@echo off
title Journey V3 private preview (cinematic correction)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-journey-v5-preview.ps1"
start "" "http://127.0.0.1:4323/journey/"
pause
