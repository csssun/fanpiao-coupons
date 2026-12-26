@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 20.12 或更高版本和 Python 3，再重新打开此文件。
  pause
  exit /b 1
)
node.exe server/start.mjs --open
if errorlevel 1 pause

