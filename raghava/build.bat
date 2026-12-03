@echo off
rem Builds the Raghava transition planner and the .skyc core. Needs g++ (MinGW or any GCC) on the PATH.
cd /d "%~dp0"
g++ -O3 -std=c++14 -march=core2 -mfpmath=sse -static -o raghava.exe raghava.cpp
g++ -O3 -std=c++14 -march=core2 -mfpmath=sse -static -o raghava_skyc.exe skyc_core.cpp
if errorlevel 1 (echo Build failed.) else (echo raghava.exe is built. & python test_raghava.py)
