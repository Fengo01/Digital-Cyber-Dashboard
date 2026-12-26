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
rem Ordnernamen dieses Rechners (samt Benutzername) nicht in die Programme schreiben; spaetere Angaben gehen vor
set REMAP=--config "target.x86_64-pc-windows-msvc.rustflags=['--remap-path-prefix=%USERPROFILE%=~','--remap-path-prefix=%SRC:~0,-1%=projekt']"
rem Tauri schreibt den Projektordner selbst ins Programm: deshalb ueber einen voruebergehenden Laufwerksbuchstaben bauen
set "LW="
for %%d in (P Q R S T U V W) do if not defined LW if not exist %%d:\ (subst %%d: "%SRC:~0,-1%" >nul 2>nul && set "LW=%%d:")
if not defined LW (
  echo FEHLER: kein freier Laufwerksbuchstabe von P bis W.
  goto :err
)
pushd "%LW%\apps"
echo [1/2] Dashboard bauen...
"%CARGO%" build --locked --release %REMAP% -p digital-dashboard || (popd & goto :err)
echo [2/2] Installationsprogramm bauen...
"%CARGO%" build --locked --release %REMAP% -p dashboard-setup || (popd & goto :err)
popd
subst %LW% /d
set "LW="
for %%f in (digital-dashboard dashboard-setup) do findstr /m /i /l /c:"Users\\%USERNAME%" "%SRC%apps\target\release\%%f.exe" >nul && (
  echo FEHLER: %%f.exe enthaelt den Benutzernamen.
  goto :err
)
for %%f in (digital-dashboard dashboard-setup) do findstr /m /i /l /c:"%SRC:~2,-1%" "%SRC%apps\target\release\%%f.exe" >nul && (
  echo FEHLER: %%f.exe enthaelt den Projektordner.
  goto :err
)
for /f "tokens=2 delims== " %%v in ('findstr /r /c:"^version = " "%SRC%apps\Cargo.toml"') do set "VER=%%~v"
if not exist "%SRC%dist" mkdir "%SRC%dist"
set "OUT=%SRC%dist\Digital-Cyber-Dashboard-%VER%-Setup.exe"
copy /y "%SRC%apps\target\release\dashboard-setup.exe" "%OUT%" >nul || goto :err
echo.
echo Fertig: %OUT%
if /i not "%~1"=="/nopause" pause
exit /b 0
:err
if defined LW subst %LW% /d
echo.
echo FEHLER beim Bauen - bitte die Meldung oben kopieren.
if /i not "%~1"=="/nopause" pause
exit /b 1
