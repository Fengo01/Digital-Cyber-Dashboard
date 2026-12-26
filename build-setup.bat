@echo off
setlocal
rem Baut das Installationsprogramm (enthaelt die App) nach dist\Digital-Cyber-Dashboard-<Version>-Setup.exe.
rem Das ist die Datei, die als Release auf GitHub hochgeladen wird; das Dashboard findet sie dort als Update.
set "SRC=%~dp0"
set "CARGO=%USERPROFILE%\.cargo\bin\cargo.exe"
if not exist "%CARGO%" (
  echo FEHLER: cargo fehlt. Rust installieren: https://rustup.rs
  goto :err
)
pushd "%SRC%apps"
echo [1/2] Dashboard bauen...
"%CARGO%" build --release -p digital-dashboard || (popd & goto :err)
echo [2/2] Installationsprogramm bauen...
"%CARGO%" build --release -p dashboard-setup || (popd & goto :err)
popd
for /f "tokens=2 delims== " %%v in ('findstr /r /c:"^version = " "%SRC%apps\Cargo.toml"') do set "VER=%%~v"
if not exist "%SRC%dist" mkdir "%SRC%dist"
set "OUT=%SRC%dist\Digital-Cyber-Dashboard-%VER%-Setup.exe"
copy /y "%SRC%apps\target\release\dashboard-setup.exe" "%OUT%" >nul || goto :err
echo.
echo Fertig: %OUT%
if /i not "%~1"=="/nopause" pause
exit /b 0
:err
echo.
echo FEHLER beim Bauen - bitte die Meldung oben kopieren.
if /i not "%~1"=="/nopause" pause
exit /b 1
