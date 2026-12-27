[CmdletBinding()]
param(
    [switch]$ThreeNode,
    [string]$LaptopAddress = '192.168.137.59',
    [string]$LaptopLogin = 'ainode2',
    [ValidateRange(1,256)] [int]$MicroBatch = 8,
    [int]$ReasoningBudget = 4096,
    [switch]$NoElevate,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'

$clusterRoot = 'C:\Users\pickl\Documents\Codex\2026-12-25\so-here-s-what-i-ve-2'
$outputsDir  = Join-Path $clusterRoot 'outputs'
$workDir     = Join-Path $clusterRoot 'work'
$sshKey      = Join-Path $workDir 'workbench-ssh'
$knownHosts  = Join-Path $workDir 'workbench-known-hosts'
$pidFile     = Join-Path $workDir 'pool-tunnels.json'
$poolLog     = Join-Path $workDir 'workbench-pooled.log'

$modelFile = if ($ThreeNode) {
    Join-Path $workDir 'Qwen3.8-27B-UD-Q4_K_M.gguf'
} else {
    Join-Path $workDir 'Qwen3.8-27B-UD-Q3_K_XL.gguf'
}

if (-not (Test-Path -LiteralPath $modelFile)) {
    throw "Pooled model GGUF not found: $modelFile"
}

$modeLabel = if ($ThreeNode) {
    '3-GPU Wired Pool (Main RTX 3080 + Dell RTX 2070 + Laptop RTX 2070 = 26GB VRAM · Q4_K_M)'
} else {
    'Option 1: 2-GPU Wired Pool (Main RTX 3080 + Dell RTX 2070 = 18GB VRAM · Q3_K_XL) + Laptop Vision/Voice Sidecar'
}

Write-Host "=== Distragent 27B Pool Launcher ===" -ForegroundColor Cyan
Write-Host $modeLabel -ForegroundColor White

# 1. Stop any local Distragent llama-server processes on :18080 / :18083 (auto-elevate via UAC if elevated; leave unrelated ports like Hermes :18434 alone)
$targetPids = @(
    Get-NetTCPConnection -State Listen -LocalPort 18080,18083 -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique |
        Where-Object { $_ -gt 0 }
)
if ($targetPids.Count -gt 0) {
    Write-Host "Stopping local llama-server on :18080/:18083 (PID $($targetPids -join ', '))..." -ForegroundColor Yellow
    $needElevation = $false
    foreach ($pidToStop in $targetPids) {
        try {
            Stop-Process -Id $pidToStop -Force -ErrorAction Stop
        } catch {
            $needElevation = $true
        }
    }
    if ($needElevation) {
        $isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        if (-not $isAdmin -and -not $NoElevate) {
            Write-Host "Existing llama-server on :18080/:18083 is running elevated. Requesting Administrator permission (UAC)..." -ForegroundColor Yellow
            $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-MicroBatch', $MicroBatch, '-ReasoningBudget', $ReasoningBudget)
            if ($ThreeNode) { $argList += '-ThreeNode' }
            if ($NoPause)   { $argList += '-NoPause' }
            Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList
            exit 0
        }
        throw "Could not stop existing llama-server process(es) ($($targetPids -join ', ')). Run Start-27B-Pool.cmd as Administrator."
    }
    Start-Sleep -Seconds 2
}

# 2. Stop previous pool tunnels AND Dell's daily :18081 tunnel (preserve Laptop :18082 Vision & :18085 Voice in 2-node mode!)
if (Test-Path -LiteralPath $pidFile) {
    try {
        $oldPids = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
        foreach ($p in @($oldPids)) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }
    } catch {}
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

Write-Host "Stopping Dell daily worker tunnel (:18081) while preserving Laptop Vision (:18082) & Voice (:18085)..." -ForegroundColor Yellow
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'ssh.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
        $_.ProcessId -ne $PID -and (
            ($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'Connect-Worker\.ps1.*-Node\s+Dell') -or
            ($_.Name -eq 'ssh.exe' -and $_.CommandLine -match '127\.0\.0\.1:(18081|15052):|workbench-dell') -or
            ($ThreeNode -and $_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'Connect-Worker\.ps1.*-Node\s+Laptop') -or
            ($ThreeNode -and $_.Name -eq 'ssh.exe' -and $_.CommandLine -match '127\.0\.0\.1:(18082|25052):')
        )
    } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# 3. Free remote GPU VRAM on Dell (and Laptop only if -ThreeNode)
$eth = Get-NetAdapter -Name Ethernet -ErrorAction Stop
$dellAddr = "ainode1@fe80::1a03:73ff:fe24:b269%$($eth.ifIndex)"

Write-Host "Freeing remote GPU VRAM on Dell ($dellAddr)..." -ForegroundColor Yellow
$ErrorActionPreference = 'Continue'
& ssh -i $sshKey -o UserKnownHostsFile=$knownHosts -o HostKeyAlias=workbench-dell -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 $dellAddr "pkill -f 'llama-server|rpc-server' || true" 2>$null
if ($ThreeNode) {
    Write-Host "Freeing remote GPU VRAM on Laptop ($LaptopLogin@$LaptopAddress)..." -ForegroundColor Yellow
    & ssh -i $sshKey -o UserKnownHostsFile=$knownHosts -o HostKeyAlias=workbench-laptop -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 "$LaptopLogin@$LaptopAddress" "pkill -f 'llama-server|rpc-server' || true" 2>$null
}
$ErrorActionPreference = 'Stop'
Start-Sleep -Seconds 2

# 4. Launch detached hidden SSH RPC tunnel(s) via WMI so they survive shell exit cleanly
$si = ([wmiclass]"Win32_ProcessStartup").CreateInstance()
$si.ShowWindow = 0
$procClass = [wmiclass]"Win32_Process"
$connector = Join-Path $outputsDir 'Connect-Worker.ps1'

$tunnelPids = @()
$dellLog = Join-Path $workDir 'dell-rpc.log'
if (Test-Path -LiteralPath $dellLog) { Clear-Content -LiteralPath $dellLog -ErrorAction SilentlyContinue }
Write-Host "Starting hidden Dell RPC worker tunnel (127.0.0.1:15052 -> Dell :50052)..." -ForegroundColor Cyan
$dellCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$connector`" -Node Dell -Rpc -Serve -AutoReconnect -LogPath `"$dellLog`""
$dellRes = $procClass.Create($dellCmd, $clusterRoot, $si)
$tunnelPids += [int]$dellRes.ProcessId

$lapLog = Join-Path $workDir 'laptop-rpc.log'
if ($ThreeNode) {
    if (Test-Path -LiteralPath $lapLog) { Clear-Content -LiteralPath $lapLog -ErrorAction SilentlyContinue }
    Write-Host "Starting hidden Laptop RPC worker tunnel (127.0.0.1:25052 -> Laptop :50052)..." -ForegroundColor Cyan
    $lapCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$connector`" -Node Laptop -LaptopAddress `"$LaptopAddress`" -LaptopLogin `"$LaptopLogin`" -Rpc -Serve -AutoReconnect -LogPath `"$lapLog`""
    $lapRes = $procClass.Create($lapCmd, $clusterRoot, $si)
    $tunnelPids += [int]$lapRes.ProcessId
}
$tunnelPids | ConvertTo-Json | Set-Content -Path $pidFile -Encoding UTF8

# Wait for BOTH the local SSH forward AND the remote ggml-rpc-server CUDA startup (prevents silent RPC handshake failure!)
Write-Host "Waiting for remote ggml-rpc-server CUDA initialization..." -ForegroundColor Gray
$rpcReady = $false
for ($i = 0; $i -lt 45; $i++) {
    $dellLocal = [bool](Get-NetTCPConnection -State Listen -LocalPort 15052 -ErrorAction SilentlyContinue)
    $dellBanner = (Test-Path -LiteralPath $dellLog) -and ((Get-Content -LiteralPath $dellLog -Raw -ErrorAction SilentlyContinue) -match 'Starting RPC server')
    $lapReady = $true
    if ($ThreeNode) {
        $lapLocal = [bool](Get-NetTCPConnection -State Listen -LocalPort 25052 -ErrorAction SilentlyContinue)
        $lapBanner = (Test-Path -LiteralPath $lapLog) -and ((Get-Content -LiteralPath $lapLog -Raw -ErrorAction SilentlyContinue) -match 'Starting RPC server')
        $lapReady = $lapLocal -and $lapBanner
    }
    if ($dellLocal -and $dellBanner -and $lapReady) {
        # Extra check: confirm remote port 50052 is actually accepting connections on Dell
        $ErrorActionPreference = 'Continue'
        $remoteListening = & ssh -i $sshKey -o UserKnownHostsFile=$knownHosts -o HostKeyAlias=workbench-dell -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 $dellAddr "ss -tln | grep -q ':50052 ' && echo READY || echo WAIT" 2>$null
        $ErrorActionPreference = 'Stop'
        if (($remoteListening -join '') -match 'READY') {
            $rpcReady = $true
            Write-Host "Remote ggml-rpc-server on Dell is READY on :50052 (forwarded via 127.0.0.1:15052)." -ForegroundColor Green
            break
        }
    }
    Start-Sleep -Seconds 1
}
if (-not $rpcReady) {
    Write-Host "Dell RPC worker failed to initialize in time. Tail of dell-rpc.log:" -ForegroundColor Red
    Get-Content -LiteralPath $dellLog -Tail 20 -ErrorAction SilentlyContinue
    throw "Remote ggml-rpc-server on Dell did not become ready. Aborting before llama-server spills into system RAM."
}
Start-Sleep -Seconds 1

# 5. Start the pooled coordinator on :18083
if (Test-Path -LiteralPath $poolLog) { Clear-Content -LiteralPath $poolLog -ErrorAction SilentlyContinue }

$startModelScript = Join-Path $outputsDir 'Start-Model.ps1'
if ($ThreeNode) {
    Write-Host "Starting 3-GPU pooled coordinator on :18083 (Qwen3.8-27B Q4_K_M, ubatch=$MicroBatch)..." -ForegroundColor Green
    $procInfo = & $startModelScript -ModelPath $modelFile -RpcEndpoints '127.0.0.1:15052,127.0.0.1:25052' -TensorSplit '35,27,38' -MicroBatch $MicroBatch -ReasoningBudget $ReasoningBudget
} else {
    Write-Host "Starting 2-GPU pooled coordinator on :18083 (Qwen3.8-27B Q3_K_XL, ubatch=$MicroBatch)..." -ForegroundColor Green
    $procInfo = & $startModelScript -ModelPath $modelFile -RpcEndpoints '127.0.0.1:15052' -TensorSplit '55,45' -MicroBatch $MicroBatch -ReasoningBudget $ReasoningBudget
}

Write-Host "Coordinator PID: $($procInfo.ProcessId) | Log: $($procInfo.Log)" -ForegroundColor Gray

# 6. Watch model load progress until /health returns ok AND verify RPC did not fail
Write-Host "`nLoading Qwen3.8-27B across GPUs..." -ForegroundColor Cyan
$deadline = (Get-Date).AddMinutes(4)
$ready = $false
while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Id $procInfo.ProcessId -ErrorAction SilentlyContinue)) {
        Write-Host "`nCoordinator exited unexpectedly! Tail of log:" -ForegroundColor Red
        Get-Content -LiteralPath $poolLog -Tail 25 -ErrorAction SilentlyContinue
        throw "27B Pool llama-server exited during load."
    }

    if (Test-Path -LiteralPath $poolLog) {
        $logRaw = Get-Content -LiteralPath $poolLog -Raw -ErrorAction SilentlyContinue
        if ($logRaw -match 'RPC handshake failed') {
            Write-Host "`nERROR: RPC handshake failed! Stopping llama-server so it does not spill into slow system RAM." -ForegroundColor Red
            Stop-Process -Id $procInfo.ProcessId -Force -ErrorAction SilentlyContinue
            throw "RPC handshake failed for Dell :15052. Check dell-rpc.log and retry."
        }
    }

    $pct = 0.0
    try {
        $h = Invoke-RestMethod -Uri 'http://127.0.0.1:18083/health' -TimeoutSec 2
        if ($h.status -eq 'ok') {
            $ready = $true
            Write-Host "`r[##############################] 100% (READY)        " -ForegroundColor Green
            break
        }
    } catch {
        if (Test-Path -LiteralPath $poolLog) {
            $tail = Get-Content -LiteralPath $poolLog -Tail 200 -ErrorAction SilentlyContinue
            $match = $tail | Select-String -Pattern '"value":([0-9.]+)' | Select-Object -Last 1
            if ($match) {
                $pct = [math]::Round([double]$match.Matches[0].Groups[1].Value * 100, 1)
            }
        }
    }

    $filled = [math]::Min(30, [math]::Round(($pct / 100) * 30))
    $bar = ('#' * $filled) + ('-' * (30 - $filled))
    Write-Host ("`r[$bar] $pct% (loading)      ") -NoNewline -ForegroundColor Yellow
    Start-Sleep -Seconds 1
}

if (-not $ready) {
    throw "Timed out waiting for http://127.0.0.1:18083/health"
}

# Verify Dell RTX 2070 actually received model layers + run quick live speed benchmark
Write-Host "`nVerifying GPU VRAM split across Main + Dell..." -ForegroundColor Cyan
$mainVram = (& nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader) -join ''
$ErrorActionPreference = 'Continue'
$dellVram = (& ssh -i $sshKey -o UserKnownHostsFile=$knownHosts -o HostKeyAlias=workbench-dell -o StrictHostKeyChecking=accept-new -o ConnectTimeout=5 $dellAddr "nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader" 2>$null) -join ''
$ErrorActionPreference = 'Stop'
Write-Host "  Main: $mainVram" -ForegroundColor Green
Write-Host "  Dell: $dellVram" -ForegroundColor Green
if ($dellVram -match ',\s*(\d+)\s*MiB,' -and [int]$Matches[1] -lt 1000) {
    Write-Host "WARNING: Dell RTX 2070 loaded less than 1000 MiB! Model may have spilled to Main RAM." -ForegroundColor Red
}

try {
    $benchBody = @{
        model = 'workbench-pooled'
        messages = @(@{ role = 'user'; content = 'Reply with the word READY and nothing else.' })
        max_tokens = 16
        temperature = 0.0
        chat_template_kwargs = @{ enable_thinking = $false }
    } | ConvertTo-Json -Depth 4
    $bench = Invoke-RestMethod -Uri 'http://127.0.0.1:18083/v1/chat/completions' -Method Post -ContentType 'application/json' -Body $benchBody -TimeoutSec 60
    if ($bench.timings) {
        $pp = [math]::Round([double]$bench.timings.prompt_per_second, 1)
        $tg = [math]::Round([double]$bench.timings.predicted_per_second, 1)
        Write-Host ("  Live Speed Check: prefill {0} tok/s | generation {1} tok/s" -f $pp, $tg) -ForegroundColor Cyan
    }
} catch {
    Write-Host "  Speed check skipped: $($_.Exception.Message)" -ForegroundColor Yellow
}

Write-Host "`n27B Pool is ONLINE at http://127.0.0.1:18083 (workbench-pooled)!" -ForegroundColor Green
try {
    $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:18000/agents' -TimeoutSec 5
    Write-Host "`nDistragent Cluster Status:" -ForegroundColor Cyan
    foreach ($a in @($resp.agents)) {
        $isUp = $a.status -and $a.status -ne 'offline'
        $state = if ($isUp) { $a.status.ToUpperInvariant() } else { 'OFFLINE' }
        $color = if ($isUp) { 'Green' } else { 'DarkGray' }
        Write-Host ("  - {0,-8} [{1,-7}] {2,-18} {3} ({4})" -f $a.id, $state, $a.model, $a.directEndpoint, $a.gpu) -ForegroundColor $color
    }
} catch {
    Write-Host "Note: Distragent server (:18000) not reachable yet; start Distragent to use the pool." -ForegroundColor Yellow
}

if (-not $NoPause) {
    Write-Host "`nPress any key to close this window..." -ForegroundColor Gray
    $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
}
