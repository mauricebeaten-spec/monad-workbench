@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Monad Workbench
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\..\..\05-ops\scripts\monad-local.ps1" %*
set "entryStatus=%errorlevel%"
if not "%entryStatus%"=="0" if "%~1"=="" pause
exit /b %entryStatus%
