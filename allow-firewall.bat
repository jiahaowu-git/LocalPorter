@echo off
chcp 936 >nul
title LocalPorter - 防火墙放行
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
netsh advfirewall firewall add rule name="LocalPorter (TCP %PORT%)" dir=in action=allow protocol=TCP localport=%PORT% profile=private >nul
if errorlevel 1 (
  echo   添加防火墙规则失败。
  pause
  exit /b 1
)
echo.
echo   已放行 TCP %PORT% 端口（仅专用网络）。
echo   如需删除规则，请运行 remove-firewall.bat（可带上相同端口号）。
echo   netsh advfirewall firewall delete rule name="LocalPorter (TCP %PORT%)"
echo.
pause
