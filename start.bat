@echo off
chcp 936 >nul
title LocalPorter - 局域网文件互传
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   未检测到 Node.js，请先安装 Node.js 18 或更高版本：https://nodejs.org
  echo.
  pause
  exit /b 1
)
node server.js %*
echo.
pause
