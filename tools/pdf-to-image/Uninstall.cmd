@echo off
if not exist "%~dp0install.ps1" (
  echo Please extract the ZIP file first, then run this file again.
  pause
  exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0install.ps1" -Uninstall
if errorlevel 1 (
  echo.
  echo If the message says the script is not digitally signed or cannot be loaded:
  echo right-click the downloaded ZIP, choose Properties, tick Unblock, press OK,
  echo extract it again, and run this file from the new folder.
  echo On a company computer, scripts may be turned off. Please ask your IT team.
  pause
)
