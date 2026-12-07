@echo off
cd /d "%~dp0"
echo Menjalankan server lokal WebGIS di http://localhost:8080 ...
start "" "http://localhost:8080/index.html"
"D:\Kuliah\QGIS 3.44.14\bin\python-qgis-ltr.bat" -m http.server 8080
