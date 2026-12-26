@echo off
setlocal
rem Baut die Rust-Version (apps\dashboard, Tauri/WebView2) und legt sie nach
rem %LOCALAPPDATA%\AIODashboard\Digital Cyber Dashboard\Digital Cyber Dashboard.exe.
rem Die Daten (Einstellungen, Anmeldungen, Profile) in %LOCALAPPDATA%\AIODashboard bleiben unberuehrt.
set "SRC=%~dp0"
set "NAME=Digital Cyber Dashboard"
set "OUT=%LOCALAPPDATA%\AIODashboard\%NAME%"
set "OLDOUT=%LOCALAPPDATA%\AIODashboard\AIO Cyber Dashboard"
set "CARGO=%USERPROFILE%\.cargo\bin\cargo.exe"
echo === %NAME%: App bauen (Rust) ===
if not exist "%CARGO%" (
  echo FEHLER: cargo fehlt. Rust installieren: https://rustup.rs
  goto :err
)

echo [1/3] Kompilieren (beim ersten Mal einige Minuten)...
pushd "%SRC%apps"
"%CARGO%" build --release -p digital-dashboard || (popd & goto :err)
popd
set "BIN=%SRC%apps\target\release\digital-dashboard.exe"
if not exist "%BIN%" goto :err

echo [2/3] Laufendes Dashboard beenden und neue Version ablegen...
rem erst normal schliessen (gibt eingebettete Desktop-Apps wie Spotify frei), dann hart beenden
taskkill /im "%NAME%.exe" >nul 2>&1
ping -n 3 127.0.0.1 >nul
taskkill /f /im "%NAME%.exe" /t >nul 2>&1
rem 3 s warten, bis die beendete App ihre Dateien freigibt (ping statt timeout: timeout bricht ohne Konsole sofort ab)
ping -n 4 127.0.0.1 >nul
if exist "%OLDOUT%\AIO Cyber Dashboard.exe" rmdir /s /q "%OLDOUT%"
if exist "%OUT%" rmdir /s /q "%OUT%"
if exist "%OUT%" (
  ping -n 4 127.0.0.1 >nul
  rmdir /s /q "%OUT%"
)
if not exist "%OUT%" mkdir "%OUT%"
set "EXE=%OUT%\%NAME%.exe"
copy /y "%BIN%" "%EXE%" >nul || (
  echo FEHLER: Die alte App ist noch gesperrt. Bitte Dashboard schliessen oder den PC neu starten.
  goto :err
)

echo [3/3] Eintrag im Startmenue (Alle Apps) anlegen, Autostart-Verknuepfung auf die neue .exe setzen...
rem Bewusst keine Desktop-Verknuepfung. Startmenue: %APPDATA%\Microsoft\Windows\Start Menu\Programs\%NAME%.lnk
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws=New-Object -ComObject WScript.Shell; $exe=$env:EXE; $dir=Split-Path $exe; $l=$ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) ($env:NAME+'.lnk'))); $l.TargetPath=$exe; $l.WorkingDirectory=$dir; $l.IconLocation=$exe+',0'; $l.Description=$env:NAME; $l.Save(); $a=Join-Path ([Environment]::GetFolderPath('Startup')) 'Dashboard.lnk'; if(Test-Path $a){$s=$ws.CreateShortcut($a); $s.TargetPath=$exe; $s.WorkingDirectory=$dir; $s.IconLocation=$exe+',0'; $s.Save()}"
if errorlevel 1 echo HINWEIS: Startmenue-Eintrag konnte nicht angelegt werden.
echo.
echo Fertig: %EXE%
if /i not "%~1"=="/nopause" pause
exit /b 0
:err
echo.
echo FEHLER beim Bauen - bitte die Meldung oben kopieren.
if /i not "%~1"=="/nopause" pause
exit /b 1
