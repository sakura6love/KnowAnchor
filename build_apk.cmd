@echo off
setlocal
cd /d %~dp0
echo ============================================
echo  KnowAnchor Android APK one-click build
echo  Requires: JDK 17/21 + Android SDK (ANDROID_HOME / local.properties sdk.dir)
echo ============================================

if "%JAVA_HOME%"=="" (
  echo  !! JAVA_HOME not set - please install JDK 17/21 and set JAVA_HOME first.
)

echo [1/5] Building web assets (tsc + vite)...
pushd frontend
call npm run build
if errorlevel 1 ( echo  !! web build failed & popd & exit /b 1 )
echo [2/5] Syncing Capacitor android...
call npx cap sync android
if errorlevel 1 ( echo  !! cap sync failed & popd & exit /b 1 )
echo [3/5] Gradle assembleDebug...
pushd android
call .\gradlew.bat assembleDebug
if errorlevel 1 ( echo  !! gradle failed - check JDK and Android SDK & popd & popd & exit /b 1 )
popd
popd

echo [4/5] Copy APK to data\releases...
if not exist data\releases mkdir data\releases
copy /Y frontend\android\app\build\outputs\apk\debug\app-debug.apk data\releases\knowanchor-debug.apk

echo [5/5] Update latest.json (version info)...
powershell -NoProfile -Command "$j=[ordered]@{version_code=1;version_name='1.0.0';changelog='KnowAnchor debug build';apk_file='knowanchor-debug.apk';force_update=$false}; ($j|ConvertTo-Json)|Set-Content -Encoding UTF8 'data\releases\latest.json'"

echo.
echo Done. APK: data\releases\knowanchor-debug.apk
echo Install:  adb install -r data\releases\knowanchor-debug.apk
echo         or copy the APK to the phone and tap to install (allow unknown sources).
endlocal
