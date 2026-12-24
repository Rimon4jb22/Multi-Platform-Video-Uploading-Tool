@echo off
setlocal EnableExtensions
set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..\..") do set "DIST_DIR=%%~fI"
set "COMPOSE_FILE=%DIST_DIR%\compose.yaml"
set "PROJECT_NAME=mpvut-distribution"
set "FW_RULE=MPVUT LAN 1028"
set "INTERACTIVE=0"

if /I "%~1"=="install" goto :do_install
if /I "%~1"=="uninstall" goto :do_uninstall
if not "%~1"=="" (
  echo Usage: %~nx0 [install^|uninstall]
  exit /b 1
)

set "INTERACTIVE=1"
echo ==========================================
echo   MPVUT Load ^& Uninstall (LNU)
echo ==========================================
echo   [1] Load / Install MPVUT (Firewall + Docker)
echo   [2] Uninstall MPVUT (Clean Reset)
echo   [0] Exit
echo.
set /p "CHOICE=Select an option (1, 2, or 0): "
if "%CHOICE%"=="1" goto :do_install
if "%CHOICE%"=="2" goto :do_uninstall
if "%CHOICE%"=="0" exit /b 0
echo [ERROR] Invalid selection.
goto :finish_fail

:check_docker
where docker >nul 2>&1 || (echo [ERROR] Docker is required. Install Docker Desktop first.& exit /b 1)
docker info >nul 2>&1 || (echo [ERROR] Docker is not running. Start Docker Desktop first.& exit /b 1)
exit /b 0

:do_install
call :check_docker || goto :finish_fail
echo.
echo [1/2] Configuring Windows Firewall rule "%FW_RULE%" (TCP 1028, Private LAN)...
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command ^
  "$script = {" ^
  "  Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback' } | ForEach-Object { $hasLan = Get-NetIPAddress -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -match '^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)' }; if ($hasLan) { Set-NetConnectionProfile -InterfaceIndex $_.InterfaceIndex -NetworkCategory Private -ErrorAction SilentlyContinue } };" ^
  "  Remove-NetFirewallRule -DisplayName 'SMPMT LAN 1028' -ErrorAction SilentlyContinue;" ^
  "  Remove-NetFirewallRule -DisplayName 'MPVUT LAN 1028' -ErrorAction SilentlyContinue;" ^
  "  New-NetFirewallRule -DisplayName 'MPVUT LAN 1028' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 1028 -RemoteAddress @('192.168.0.0/16','10.0.0.0/8','172.16.0.0/12','LocalSubnet') -Profile Any -ErrorAction Stop | Out-Null;" ^
  "};" ^
  "$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);" ^
  "if ($isAdmin) { & $script } else {" ^
  "  $b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script.ToString()));" ^
  "  try {" ^
  "    $p = Start-Process powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$b64 -Verb RunAs -WindowStyle Hidden -Wait -PassThru;" ^
  "    if ($p.ExitCode -ne 0) { Write-Warning 'Firewall rule could not be added (exit code ' + $p.ExitCode + ').' }" ^
  "  } catch { Write-Warning 'UAC cancelled; LAN devices may be blocked by Windows Firewall.' }" ^
  "}"

echo [2/2] Building and starting MPVUT containers...
docker compose --project-name "%PROJECT_NAME%" --file "%COMPOSE_FILE%" up -d --build
if errorlevel 1 (echo [ERROR] Docker Compose failed to start MPVUT.& goto :finish_fail)

echo.
echo [SUCCESS] MPVUT is installed and running.
echo   - Local: http://localhost:1028
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "$ip=(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -match '^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback|VirtualBox|VMware|Hyper-V' } | Select-Object -First 1 -ExpandProperty IPAddress); if($ip){Write-Host ('  - LAN:   http://' + $ip + ':1028')}"
goto :finish_ok

:do_uninstall
call :check_docker || goto :finish_fail
set "MPVUT_DOCKER_RUNNING="
for /f "delims=" %%C in ('docker ps -q --filter "label=com.docker.compose.project=%PROJECT_NAME%" --filter "label=smpmt.product=SMPMT" --filter "label=smpmt.mode=docker" 2^>nul') do set "MPVUT_DOCKER_RUNNING=1"
if defined MPVUT_DOCKER_RUNNING (
  echo [WARNING] MPVUT containers are still running. Stop them in Docker Desktop or run "docker compose stop" first, then retry uninstall.
  goto :finish_fail
)

echo [1/3] Removing stopped containers and local Docker image...
docker compose --project-name "%PROJECT_NAME%" --file "%COMPOSE_FILE%" down --rmi local --remove-orphans
if errorlevel 1 (echo [ERROR] Compose could not remove this distribution's stopped containers or image; data was preserved.& goto :finish_fail)

echo [2/3] Removing Windows Firewall rule "%FW_RULE%" if present...
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command ^
  "$script = { Remove-NetFirewallRule -DisplayName 'MPVUT LAN 1028' -ErrorAction SilentlyContinue; Remove-NetFirewallRule -DisplayName 'SMPMT LAN 1028' -ErrorAction SilentlyContinue };" ^
  "$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);" ^
  "if ($isAdmin) { & $script } else {" ^
  "  $b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script.ToString()));" ^
  "  try { Start-Process powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$b64 -Verb RunAs -WindowStyle Hidden -Wait | Out-Null } catch {}" ^
  "}"

echo [3/3] Removing Support data and .env...
set "MPVUT_DIST_DIR=%DIST_DIR%"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "$root=(Resolve-Path -LiteralPath $env:MPVUT_DIST_DIR).Path; foreach($rel in @('Support','.env')){$target=Join-Path $root $rel; if(Test-Path -LiteralPath $target){$item=Get-Item -LiteralPath $target -Force; if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or -not $item.FullName.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw ('Unsafe uninstall path: '+$rel)}; Remove-Item -LiteralPath $item.FullName -Recurse -Force}; if(Test-Path -LiteralPath $target){throw ('Could not remove: '+$rel)}}"
if errorlevel 1 (echo [ERROR] Safe cleanup failed. Core and remaining data were preserved for inspection.& goto :finish_fail)

echo [SUCCESS] MPVUT was uninstalled. Containers, local image, firewall rule, and Support data were removed; only Core and Docker setup files remain.
goto :finish_ok

:finish_ok
if "%INTERACTIVE%"=="1" pause
exit /b 0

:finish_fail
if "%INTERACTIVE%"=="1" pause
exit /b 1
