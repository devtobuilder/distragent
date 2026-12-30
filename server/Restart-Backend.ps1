$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $PSScriptRoot 'index.cjs'
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$port = if ($env:DISTRAGENT_PORT) { [int]$env:DISTRAGENT_PORT } else { [int]$config.port }
$origin = "http://127.0.0.1:$port"

function Get-DistragentHealth {
    try { Invoke-RestMethod "$origin/health" -TimeoutSec 2 }
    catch { $null }
}

function Find-NodeExecutable {
    param([string]$Preferred)
    if ($Preferred -and (Test-Path -LiteralPath $Preferred -PathType Leaf)) { return $Preferred }
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) { return $cmd.Source }
    $candidates = @(
        (Join-Path $env:APPDATA 'fnm\aliases\default\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'hermes\tools\node-26.15.1-win32-x64\node.exe'),
        'C:\Program Files\nodejs\node.exe'
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c }
    }
    return $null
}

try {
    $nodeExecutable = $null
    $oldBackendId = $null
    $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1

    if ($listener) {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
        $entryFull = [regex]::Escape($entry)
        $isDistragentNode = $owner -and $owner.Name -eq 'node.exe' -and (
            $owner.CommandLine -match $entryFull -or
            $owner.CommandLine -match '(?:^|[\s"''])server[\\/]index\.cjs(?:[\s"'']|$)'
        )
        $health = Get-DistragentHealth
        if (-not $isDistragentNode -and ($null -eq $health -or $health.app -ne 'Distragent')) {
            throw "Port $port is in use by another program (PID $($listener.OwningProcess)). It was left running."
        }

        if ($health -and $health.app -eq 'Distragent') {
            $cluster = $null
            try { $cluster = (Invoke-RestMethod "$origin/api/cluster/status" -TimeoutSec 4).cluster } catch {}
            if ($cluster -and $cluster.switching) {
                throw 'Distragent is currently switching the GPU pool. Try again once it finishes.'
            }
        }

        $nodeExecutable = $owner.ExecutablePath
        $oldBackendId = $owner.ProcessId
        Write-Host "Stopping Distragent backend (PID $oldBackendId)..."
        Stop-Process -Id $oldBackendId -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $oldBackendId -Timeout 5 -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 300
        if (Get-Process -Id $oldBackendId -ErrorAction SilentlyContinue) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'SilentlyContinue'
            try { Start-Process -FilePath 'taskkill.exe' -ArgumentList "/PID $oldBackendId /T /F" -WindowStyle Hidden -Wait } catch {}
            $ErrorActionPreference = $prevEap
            Start-Sleep -Milliseconds 500
        }
        if (Get-Process -Id $oldBackendId -ErrorAction SilentlyContinue) {
            throw 'The Distragent backend did not stop (try running as Administrator).'
        }
    }

    $nodeExecutable = Find-NodeExecutable -Preferred $nodeExecutable

    # Wait briefly for port to release (or for Watch-Origin supervisor to auto-relaunch it)
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
        $h = Get-DistragentHealth
        if ($h -and $h.app -eq 'Distragent') { break }
        if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 500
    }

    if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
        if (-not $nodeExecutable) {
            throw 'Node.js was not found. Install Node.js or launch Distragent from its usual shortcut.'
        }
        Write-Host "Starting Distragent backend on port $port..."
        $logFile = Join-Path $root 'data\backend-restart.log'
        Start-Process -FilePath $nodeExecutable -ArgumentList ('"{0}" {1}' -f $entry, $port) -WorkingDirectory $root -WindowStyle Hidden
    }

    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $h = Get-DistragentHealth
        if ($h -and $h.app -eq 'Distragent') {
            Write-Host "Distragent is ready on $origin (boot $($h.bootId)). Refresh the app to reconnect." -ForegroundColor Green
            Start-Sleep -Seconds 1
            exit 0
        }
        Start-Sleep -Milliseconds 500
    }
    throw "The backend did not become ready on port $port. Check data\backend-restart.log or run 'node server\index.cjs $port' to inspect errors."
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
