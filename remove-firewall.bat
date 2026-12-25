@echo off
chcp 936 >nul
title LocalPorter - 移除防火墙规则
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo   请右键点击本文件，选择“以管理员身份运行”。
  echo.
  pause
  exit /b 1
)
set PORT=8787
if not "%~1"=="" set PORT=%~1
netsh advfirewall firewall delete rule name="LocalPorter (TCP %PORT%)" >nul 2>nul
echo.
echo   已移除 LocalPorter (TCP %PORT%) 的防火墙规则（如存在）。
echo.
pause
