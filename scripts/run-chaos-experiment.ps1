[CmdletBinding()]
param(
    [int]$LocalPort = 18081,
    [int]$TimeoutSeconds = 60,
    [string]$Reason = "Controlled self-healing verification",
    [switch]$UseLocalEngine
)

$ErrorActionPreference = 'Stop'

function Wait-LocalPortOpen {
    param(
        [int]$Port,
        [int]$WaitSeconds = 20
    )
    $deadline = (Get-Date).AddSeconds($WaitSeconds)
    while ((Get-Date) -lt $deadline) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(250, $false) -and $client.Connected) {
                $client.EndConnect($iar)
                return $true
            }
        } catch {
            # Ignore retry failures while port-forward initializes
        } finally {
            $client.Dispose()
        }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

$portForwardProcess = $null

try {
    Write-Host "==> Checking victim-service health before chaos experiment" -ForegroundColor Cyan
    $depJson = (& kubectl get deployment victim-service -n kubepulse -o json) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) {
        throw "Could not read deployment/victim-service in namespace kubepulse"
    }
    $readyReplicas = if ($null -ne $depJson.status.readyReplicas) { [int]$depJson.status.readyReplicas } else { 0 }
    if ($readyReplicas -lt 3) {
        throw "Expected 3 ready victim-service replicas before experiment, found $readyReplicas"
    }
    Write-Host "victim-service is healthy ($readyReplicas/3 Ready)." -ForegroundColor Green

    if (-not $UseLocalEngine) {
        Write-Host "`nStarting temporary port-forward on 127.0.0.1:$LocalPort -> svc/chaos-engine:8081..." -ForegroundColor Cyan
        $portForwardProcess = Start-Process -FilePath "kubectl" `
            -ArgumentList @("port-forward", "-n", "kubepulse", "svc/chaos-engine", "${LocalPort}:8081") `
            -WindowStyle Hidden -PassThru

        if (-not (Wait-LocalPortOpen -Port $LocalPort -WaitSeconds 20)) {
            throw "Timed out waiting for port-forward to svc/chaos-engine on port $LocalPort"
        }
    }

    $baseUrl = "http://127.0.0.1:$LocalPort"
    $health = Invoke-RestMethod -Uri "$baseUrl/api/chaos/health" -TimeoutSec 5
    if (-not $health.kubernetesConnected -or -not $health.deploymentAvailable) {
        throw "Chaos Engine is not ready to run an experiment: $($health.message)"
    }

    Write-Host "`n==> Triggering controlled pod termination via POST /api/chaos/kill-pod" -ForegroundColor Cyan
    $payload = @{
        reason         = $Reason
        timeoutSeconds = $TimeoutSeconds
    } | ConvertTo-Json

    $trigger = Invoke-RestMethod -Uri "$baseUrl/api/chaos/kill-pod" -Method Post -ContentType "application/json" -Body $payload -TimeoutSec 15
    $experimentId = $trigger.experimentId
    Write-Host "Experiment ID : $experimentId"
    Write-Host "Initial Status: $($trigger.status)"
    Write-Host "Deleted Pod   : $($trigger.terminatedPod)"
    Write-Host "Start Time    : $($trigger.startTime)"

    Write-Host "`n==> Polling experiment status until completion..." -ForegroundColor Cyan
    $terminalStates = @("RECOVERED", "FAILED", "TIMED_OUT", "REJECTED", "CANCELLED")
    $lastStatus = $null
    $finalResult = $null
    $pollDeadline = (Get-Date).AddSeconds($TimeoutSeconds + 15)

    while ((Get-Date) -lt $pollDeadline) {
        $result = Invoke-RestMethod -Uri "$baseUrl/api/chaos/experiments/$experimentId" -TimeoutSec 5
        if ($result.status -ne $lastStatus) {
            Write-Host ("[{0}] Status={1} | Replacement={2} | {3}" -f (Get-Date -Format "HH:mm:ss"), $result.status, $result.replacementPod, $result.message)
            $lastStatus = $result.status
        }
        if ($terminalStates -contains $result.status) {
            $finalResult = $result
            break
        }
        Start-Sleep -Seconds 2
    }

    if ($null -eq $finalResult) {
        throw "Timed out polling experiment '$experimentId'"
    }

    Write-Host "`n=== Chaos Experiment Result ===" -ForegroundColor Cyan
    Write-Host "Experiment ID       : $($finalResult.experimentId)"
    Write-Host "Final Status        : $($finalResult.status)"
    Write-Host "Deleted Pod         : $($finalResult.terminatedPod)"
    Write-Host "Replacement Pod     : $($finalResult.replacementPod)"
    Write-Host "Recovery Time (ms)  : $($finalResult.recoveryTimeMs)"
    Write-Host "Recovery Successful : $($finalResult.recoverySuccessful)"
    Write-Host "Message             : $($finalResult.message)"

    Write-Host "`n=== Current victim-service Pods in Kubernetes ===" -ForegroundColor Cyan
    & kubectl get deployment,pods -n kubepulse -l app=victim-service

    if ($finalResult.status -eq "RECOVERED" -and $finalResult.recoverySuccessful -eq $true) {
        Write-Host "`nRESULT: PASS" -ForegroundColor Green
        exit 0
    } else {
        Write-Host "`nRESULT: FAIL" -ForegroundColor Red
        exit 1
    }
} catch {
    Write-Host "[ERROR] Chaos experiment failed: $_" -ForegroundColor Red
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
} finally {
    if ($null -ne $portForwardProcess -and -not $portForwardProcess.HasExited) {
        Stop-Process -Id $portForwardProcess.Id -Force -ErrorAction SilentlyContinue
    }
}
