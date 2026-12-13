@echo off
rem EAR Link Importer: локальный сервис скачивания треков (yt-dlp)
rem Запуск двойным кликом, окно можно свернуть. Остановка: закрыть окно.
cd /d "%~dp0"
node ear-importer-service.mjs
pause
