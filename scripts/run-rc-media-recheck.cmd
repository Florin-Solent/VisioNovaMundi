@echo off
title Journey V3 RC media re-check
powershell -NoProfile -ExecutionPolicy Bypass -NoExit -File "%~dp0run-rc-release-check.ps1" -SkipReleaseCheck
