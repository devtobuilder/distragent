
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$entryScript = Join-Path $PSScriptRoot 'index.cjs'
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$nodeExecutable = Join-Path $env:APPDATA 'fnm\aliases\default\node.exe'
if (!(Test-Path -LiteralPath $nodeExecutable -PathType Leaf)) { $nodeExecutable = (Get-Command node.exe).Source }
$logRoot = Join-Path $projectRoot 'data'
$supervisorLog = Join-Path $logRoot 'origin-watch.log'
$historyLog = Join-Path $logRoot 'origin-watch.history.log'
$stdoutLog = Join-Path $logRoot 'origin-watch.stdout.log'
$stderrLog = Join-Path $logRoot 'origin-watch.stderr.log'
$process = $null
$backoff = 2

function Archive-CrashLogs {
    param([string]$Reason)
    try {
        foreach ($pair in @(@('stderr', $stderrLog), @('stdout', $stdoutLog))) {
            $label = $pair[0]; $file = $pair[1]
            if (Test-Path -LiteralPath $file) {
                $item = Get-Item -LiteralPath $file -ErrorAction SilentlyContinue
                if ($item -and $item.Length -gt 0) {
                    $content = Get-Content -LiteralPath $file -Raw -ErrorAction SilentlyContinue
                    if ($content -and $content.Trim().Length -gt 0) {
                        Add-Content -LiteralPath $historyLog -Value ("`n=== {0} ({1} {2}) ===`n{3}" -f (Get-Date -Format o), $Reason, $label, $content.TrimEnd()) -ErrorAction SilentlyContinue
                    }
                }
            }
        }
    } catch {}
}

while ($true) {
    if ($process -and !$process.HasExited) {
        Start-Sleep -Seconds 3
        continue
    }
    if ($process) {
        $exitCode = $process.ExitCode
        Archive-CrashLogs -Reason ("backend exited code=$exitCode pid=$($process.Id)")
        Add-Content -LiteralPath $supervisorLog -Value ('{0}: backend exited code={1} pid={2}' -f (Get-Date -Format o), $exitCode, $process.Id)
        $backoff = [Math]::Min(30, $backoff * 2)
        $process = $null
        Start-Sleep -Seconds $backoff
    }
    $listener = Get-NetTCPConnection -LocalPort $config.port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction SilentlyContinue
        if ($owner.CommandLine -match '[\\/]outputs[\\/]Workbench-Router\.cjs"?(?:\s|$)') {
            Add-Content -LiteralPath $supervisorLog -Value ('{0}: removing legacy Workbench router from the configured Distragent port' -f (Get-Date -Format o))
            Stop-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 2
            continue
        }
        $backoff = 2
        Start-Sleep -Seconds 4
        continue
    }
    Archive-CrashLogs -Reason 'pre-start'
    $nodeOptions = @{
        FilePath = $nodeExecutable
        ArgumentList = ('"' + $entryScript + '" ' + [int]$config.port)
        WorkingDirectory = $projectRoot
        WindowStyle = 'Hidden'
        RedirectStandardOutput = $stdoutLog
        RedirectStandardError = $stderrLog
        PassThru = $true
    }
    try {
        $process = Start-Process @nodeOptions
        # Cache Handle so Windows PowerShell 5.1 populates ExitCode after process exits
        $null = $process.Handle
        Add-Content -LiteralPath $supervisorLog -Value ('{0}: started backend PID {1}' -f (Get-Date -Format o), $process.Id)
    } catch {
        Add-Content -LiteralPath $supervisorLog -Value ('{0}: launch failed: {1}' -f (Get-Date -Format o), $_.Exception.Message)
    }
    Start-Sleep -Seconds 3
}
