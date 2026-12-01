@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo === CRM - installation des dependances ===
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo Node.js est introuvable.
    echo Installez-le depuis https://nodejs.org puis relancez ce fichier.
    echo.
    pause
    exit /b 1
)

for /f "tokens=1 delims=v." %%v in ('node -v') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 18 (
    echo Node.js !NODE_MAJOR! detecte, mais ce projet a besoin de Node.js 18 ou plus recent.
    echo Mettez a jour Node.js depuis https://nodejs.org puis relancez ce fichier.
    echo.
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo npm est introuvable ^(il vient normalement avec Node.js^).
    echo Reinstallez Node.js depuis https://nodejs.org puis relancez ce fichier.
    echo.
    pause
    exit /b 1
)

if not exist ".env" (
    if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
        echo Fichier .env cree a partir de .env.example : pensez a y mettre vos parametres SMTP.
        echo.
    )
)

echo Installation des dependances ^(npm install^), patientez...
echo.
call npm install --no-fund --no-audit
if errorlevel 1 (
    echo.
    echo L'installation a echoue. Voir le message ci-dessus.
    pause
    exit /b 1
)

echo.
echo Dependances installees. Vous pouvez maintenant lancer le CRM ^(npm start^).
pause
exit /b 0
