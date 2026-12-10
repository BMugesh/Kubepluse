[CmdletBinding()]
param(
    [int]$ChaosPort = 18081,
    [int]$TelemetryPort = 18082,
    [int]$TimeoutSeconds = 90,
    [switch]$UseLocalServices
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

$chaosForward = $null
$telemetryForward = $null

try {
    Write-Host "==> Step 1: Confirm victim-service has 3 Ready replicas" -ForegroundColor Cyan
    $depJson = (& kubectl get deployment victim-service -n kubepulse -o json) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) {
        throw "Could not read deployment/victim-service in kubepulse"
    }
    $readyReplicas = if ($null -ne $depJson.status.readyReplicas) { [int]$depJson.status.readyReplicas } else { 0 }
    if ($readyReplicas -lt 3) {
        throw "victim-service is not healthy ($readyReplicas/3 Ready)"
    }
    Write-Host "victim-service is healthy ($readyReplicas/3 Ready)." -ForegroundColor Green

    Write-Host "`n==> Step 2: Capturing baseline victim-service pods" -ForegroundColor Cyan
    $initialPods = (& kubectl get pods -n kubepulse -l app=victim-service -o json | ConvertFrom-Json).items
    $initialPodNames = $initialPods | ForEach-Object { $_.metadata.name }
    Write-Host "Current pods: $($initialPodNames -join ', ')"

    if (-not $UseLocalServices) {
        Write-Host "`n==> Starting port-forwards to chaos-engine ($ChaosPort -> 8081) and telemetry-hub ($TelemetryPort -> 8082)" -ForegroundColor Cyan
        $chaosForward = Start-Process -FilePath "kubectl" `
            -ArgumentList @("port-forward", "-n", "kubepulse", "svc/chaos-engine", "${ChaosPort}:8081") `
            -WindowStyle Hidden -PassThru
        $telemetryForward = Start-Process -FilePath "kubectl" `
            -ArgumentList @("port-forward", "-n", "kubepulse", "svc/telemetry-hub", "${TelemetryPort}:8082") `
            -WindowStyle Hidden -PassThru

        if (-not (Wait-LocalPortOpen -Port $ChaosPort -WaitSeconds 20)) {
            throw "Timed out waiting for port-forward to svc/chaos-engine on port $ChaosPort"
        }
        if (-not (Wait-LocalPortOpen -Port $TelemetryPort -WaitSeconds 20)) {
            throw "Timed out waiting for port-forward to svc/telemetry-hub on port $TelemetryPort"
        }
    }

    $chaosUrl = "http://127.0.0.1:$ChaosPort"
    $telemetryUrl = "http://127.0.0.1:$TelemetryPort"

    Write-Host "`n==> Step 3: Recording baseline incident count and health" -ForegroundColor Cyan
    $telHealth = (Invoke-RestMethod -Uri "$telemetryUrl/api/telemetry/health" -TimeoutSec 5).data
    if (-not $telHealth.kubernetesConnected) {
        throw "Telemetry Hub is not connected to Kubernetes"
    }
    $baselineIncidentsResp = Invoke-RestMethod -Uri "$telemetryUrl/api/telemetry/incidents?limit=1" -TimeoutSec 5
    $baselineTotal = if ($null -ne $baselineIncidentsResp.meta.total) { [int]$baselineIncidentsResp.meta.total } else { @($baselineIncidentsResp.data).Count }
    Write-Host "Telemetry Hub connected (mongoConnected=$($telHealth.mongoConnected)). Baseline incidents: $baselineTotal"

    Write-Host "`n==> Step 4: Triggering controlled chaos via Chaos Engine API" -ForegroundColor Cyan
    try {
        $chaosHealth = Invoke-RestMethod -Uri "$chaosUrl/api/chaos/health" -TimeoutSec 5
        if (-not $chaosHealth.kubernetesConnected -or -not $chaosHealth.deploymentAvailable) {
            throw "Chaos Engine reported unavailable state: $($chaosHealth.message)"
        }
    } catch {
        throw "Chaos Engine API at $chaosUrl is not accessible: $_"
    }

    $triggerPayload = @{
        reason         = "Phase 3 Telemetry Hub end-to-end verification"
        timeoutSeconds = 60
    } | ConvertTo-Json

    $chaosResponse = Invoke-RestMethod -Uri "$chaosUrl/api/chaos/kill-pod" -Method Post -ContentType "application/json" -Body $triggerPayload -TimeoutSec 15
    $experimentId = $chaosResponse.experimentId
    $deletedPodName = $chaosResponse.terminatedPod
    Write-Host "Chaos Engine triggered experimentId=$experimentId, deletedPod=$deletedPodName"

    Write-Host "`n==> Step 5: Observing incident lifecycle and recovery via Telemetry Hub" -ForegroundColor Cyan
    $detectedIncident = $null
    $lastStatus = $null
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)

    while ((Get-Date) -lt $deadline) {
        $incidentsResp = Invoke-RestMethod -Uri "$telemetryUrl/api/telemetry/incidents?limit=10" -TimeoutSec 5
        $matched = @($incidentsResp.data) | Where-Object { $_.originalPodName -eq $deletedPodName -and $_.detectionTimestamp -ge $chaosResponse.startTime.Substring(0, 10) } | Select-Object -First 1

        if ($matched) {
            if ($matched.status -ne $lastStatus) {
                Write-Host ("[{0}] Incident={1} | Status={2} | Replacement={3} | RecoveryMs={4}" -f `
                    (Get-Date -Format "HH:mm:ss"), $matched.incidentId, $matched.status, $matched.replacementPodName, $matched.observedRecoveryTimeMs)
                $lastStatus = $matched.status
            }
            if ($matched.status -eq "RECOVERED") {
                $detectedIncident = $matched
                break
            }
            if ($matched.status -in @("FAILED", "TIMED_OUT")) {
                $detectedIncident = $matched
                throw "Telemetry Hub incident $($matched.incidentId) ended with $($matched.status)"
            }
        }
        Start-Sleep -Seconds 2
    }

    if ($null -eq $detectedIncident) {
        throw "Telemetry Hub did not report a RECOVERED incident for '$deletedPodName' within ${TimeoutSeconds}s"
    }

    Write-Host "`n==> Step 6: Verifying Deployment restoration and MongoDB persistence" -ForegroundColor Cyan
    $postDep = (& kubectl get deployment victim-service -n kubepulse -o json) | ConvertFrom-Json
    $postReady = if ($null -ne $postDep.status.readyReplicas) { [int]$postDep.status.readyReplicas } else { 0 }
    if ($postReady -lt 3) {
        throw "victim-service Deployment has only $postReady/3 ready replicas after recovery"
    }

    $persistedIncidentResp = Invoke-RestMethod -Uri "$telemetryUrl/api/telemetry/incidents/$($detectedIncident.incidentId)" -TimeoutSec 5
    $persistedIncident = $persistedIncidentResp.data
    $postListMeta = (Invoke-RestMethod -Uri "$telemetryUrl/api/telemetry/incidents?limit=1" -TimeoutSec 5).meta

    if (-not $telHealth.mongoConnected -or $postListMeta.source -ne "mongodb") {
        throw "Incident persistence could not be verified in MongoDB (mongoConnected=$($telHealth.mongoConnected), source=$($postListMeta.source))"
    }
    if ($null -eq $persistedIncident.observedRecoveryTimeMs -or [int]$persistedIncident.observedRecoveryTimeMs -lt 0) {
        throw "observedRecoveryTimeMs was not populated on recovered incident"
    }

    Write-Host "`n=== Phase 3 End-to-End Telemetry Report ===" -ForegroundColor Cyan
    Write-Host "Experiment ID            : $experimentId"
    Write-Host "Incident ID              : $($persistedIncident.incidentId)"
    Write-Host "Original Pod             : $($persistedIncident.originalPodName) ($($persistedIncident.originalPodUid))"
    Write-Host "Replacement Pod          : $($persistedIncident.replacementPodName) ($($persistedIncident.replacementPodUid))"
    Write-Host "Incident Status          : $($persistedIncident.status)"
    Write-Host "Observed Recovery Time   : $($persistedIncident.observedRecoveryTimeMs) ms"
    Write-Host "Deployment Readiness     : $postReady/3 Ready"
    Write-Host "MongoDB Source           : $($postListMeta.source) (totalIncidents=$($postListMeta.total))"

    Write-Host "`nRESULT: PASS" -ForegroundColor Green
    exit 0
} catch {
    Write-Host "[ERROR] Telemetry E2E test failed: $_" -ForegroundColor Red
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
} finally {
    if ($null -ne $chaosForward -and -not $chaosForward.HasExited) {
        Stop-Process -Id $chaosForward.Id -Force -ErrorAction SilentlyContinue
    }
    if ($null -ne $telemetryForward -and -not $telemetryForward.HasExited) {
        Stop-Process -Id $telemetryForward.Id -Force -ErrorAction SilentlyContinue
    }
}
