@echo off
cls

rem -- Vulkan SDK location. The official SDK installer sets %VULKAN_SDK%.
rem    If it is not set, fall back to a common install path.
if not defined VULKAN_SDK set "VULKAN_SDK=C:\VulkanSDK\Vulkan"

del Vk.obj         2>nul
del Params.obj     2>nul
del cJSON.obj      2>nul
del Vk.res         2>nul
del Vk.exe         2>nul

rem -- Compile cJSON (C source) from third_party/cJSON. /Fo forces the .obj
rem    into the current directory so the link line stays simple.
cl.exe /c /TC /Fo".\cJSON.obj" third_party\cJSON\cJSON.c
if errorlevel 1 goto :error

rem -- Compile Params.cpp (C++). Needs the cJSON header path via /I.
cl.exe /c /EHsc /I third_party\cJSON Params.cpp
if errorlevel 1 goto :error

rem -- Compile Vk.cpp (C++)
cl.exe /c /EHsc /I "%VULKAN_SDK%\include" Vk.cpp
if errorlevel 1 goto :error

rem -- Resource compile
rc.exe Vk.rc
if errorlevel 1 goto :error

rem -- Link everything
link.exe Vk.obj Params.obj cJSON.obj Vk.res ^
    /LIBPATH:"%VULKAN_SDK%\lib" ^
    user32.lib gdi32.lib ^
    /SUBSYSTEM:WINDOWS
if errorlevel 1 goto :error

rem -- Sphere.dll must sit next to the executable (or in a system dir / on PATH).
rem    Copy the vendored DLL beside Vk.exe so the build runs anywhere.
copy /Y third_party\Sphere\Sphere.dll Sphere.dll >nul

Vk.exe
goto :eof

:error
echo.
echo BUILD FAILED.
exit /b 1
