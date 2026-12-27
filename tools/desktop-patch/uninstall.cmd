@echo off
setlocal EnableExtensions
set "DSH_PATCH_SCRIPT=%~dp0uninstall.cjs"
set "DSH_APP_EXE=%DSH_DESKTOP_EXE%"
if not defined DSH_APP_EXE set "DSH_APP_EXE=%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe"
if not exist "%DSH_APP_EXE%" goto try_node
set "ELECTRON_RUN_AS_NODE=1"
"%DSH_APP_EXE%" "%DSH_PATCH_SCRIPT%" %*
set "DSH_PATCH_RC=%ERRORLEVEL%"
goto finish
:try_node
where node >nul 2>nul
if errorlevel 1 goto no_runtime
node "%DSH_PATCH_SCRIPT%" %*
set "DSH_PATCH_RC=%ERRORLEVEL%"
goto finish
:no_runtime
echo [dsh-wait-reminders] Neither DeepSeek Harness Desktop nor Node.js was found.
echo Install Desktop 0.4.0-rc.1, set DSH_DESKTOP_EXE to the full path of "DeepSeek Harness.exe", or install Node.js 24 on PATH.
set "DSH_PATCH_RC=127"
goto finish
:finish
if not "%DSH_PATCH_RC%"=="0" echo [dsh-wait-reminders] Failed with exit code %DSH_PATCH_RC%.
if /i not "%DSH_NO_PAUSE%"=="1" (
  echo.
  echo Press any key to close...
  pause >nul
)
endlocal & exit /b %DSH_PATCH_RC%
