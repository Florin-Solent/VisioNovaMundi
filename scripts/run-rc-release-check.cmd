@echo off
title Journey V3 RC release check
powershell -NoProfile -ExecutionPolicy Bypass -NoExit -File "%~dp0run-rc-release-check.ps1"
