param(
    [Parameter(Mandatory = $true)]
    [int]$ProcessId
)

$process = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
$expectedScripts = @(
    (Join-Path $PSScriptRoot 'run_detached.py'),
    (Join-Path $PSScriptRoot 'run_application.py'),
    (Join-Path $PSScriptRoot 'manage.py')
)
foreach ($script in $expectedScripts) {
    # Match only this checkout's full script path. Common basenames such as
    # manage.py or run_application.py can belong to unrelated Python services.
    $normalizedScript = [IO.Path]::GetFullPath($script)
    if ($process -and $process.CommandLine -and
        $process.CommandLine.IndexOf($normalizedScript, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        exit 0
    }
}

# Some Windows hosts deny CIM command-line inspection even for this user's own
# process. In that case require both this project's interpreter and its recent
# PID record before treating a listener as an SMPMT process.
$supportRoot = if ($env:SMPMT_SUPPORT_ROOT) {
    [IO.Path]::GetFullPath($env:SMPMT_SUPPORT_ROOT)
} else {
    Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'Support'
}
$venvPython = Join-Path $supportRoot 'Setup\backend-venv\Scripts\python.exe'
$runningProcess = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
if ($runningProcess -and $runningProcess.Path -and (Test-Path -LiteralPath $venvPython)) {
    $runningPath = [IO.Path]::GetFullPath($runningProcess.Path)
    $expectedPath = [IO.Path]::GetFullPath($venvPython)
    if ($runningPath.Equals($expectedPath, [StringComparison]::OrdinalIgnoreCase)) {
        $logs = Join-Path $supportRoot 'Logs'
        foreach ($pidFile in (Get-ChildItem -LiteralPath $logs -Filter 'smpmt-*.pid' -File -ErrorAction SilentlyContinue)) {
            $recordedPid = (Get-Content -LiteralPath $pidFile.FullName -TotalCount 1 -ErrorAction SilentlyContinue)
            $age = [Math]::Abs(($runningProcess.StartTime - $pidFile.LastWriteTime).TotalSeconds)
            if ($recordedPid -eq [string]$ProcessId -and $age -le 15) {
                exit 0
            }
        }
    }
}
exit 1
