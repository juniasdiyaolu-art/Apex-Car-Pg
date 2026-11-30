@echo off
title LocalDrop Windows Server
echo Starting LocalDrop local Wi-Fi transfer server...
python -m pip install -r requirements.txt --quiet
python localdrop_server.py
pause
