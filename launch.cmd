@echo off
rem ===  Spotify Genre Mapper launcher  ===
rem Double-click this file. It starts a tiny local server and opens your browser.
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel%==0 (
  node server.js
  goto :end
)

echo Node.js was not found on PATH. Trying Python as a fallback...
start "" http://127.0.0.1:8888/
where py >nul 2>nul && ( py -m http.server 8888 & goto :end )
where python >nul 2>nul && ( python -m http.server 8888 & goto :end )

echo.
echo Could not find Node.js or Python to run the local server.
echo Install Node from https://nodejs.org and re-run this file.

:end
echo.
pause
