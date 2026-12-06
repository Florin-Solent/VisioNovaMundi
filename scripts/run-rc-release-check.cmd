@echo off
title Journey V3 release check
powershell -NoProfile -ExecutionPolicy Bypass -NoExit -File "%~dp0run-rc-release-check.ps1"
