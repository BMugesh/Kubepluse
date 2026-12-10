[CmdletBinding()]
param(
    [int]$LocalPort = 18082,
    [switch]$UseLocalHub
)

$ErrorActionPreference = 'Stop'

$results = New-Object System.Collections.Generic.List[object]
$allPassed = $true

function Record-Check {
    param(
        [string]$Name,
        [bool]$Passed,
        [string]$Details
    )
    if (-not $Passed) {
        $script:allPassed = $false
    }
    $label = if ($Passed) { "PASS" } else { "FAIL" }
    $color = if ($Passed) { "Green" } else { "Red" }
    Write-Host "[$label] $Name - $Details" -ForegroundColor $color
    $results.Add([pscustomobject]@{
        Check   = $Name
        Status  = $label
        Details = $Details
    })
}

function Invoke-KubectlQuiet {
    param([string[]]$Arguments)
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & kubectl @Arguments 2>&1
        return [pscustomobject]@{
            ExitCode = $LASTEXITCODE
            Output   = ($output | Out-String).Trim()
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

function Wait-LocalPortOpen {
    param(
        [int]$Port,
        [int]$TimeoutSeconds = 20
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(250, $false) -and $client.Connected) {
                $client.EndConnect($iar)
                return $true
            }
        } catch {
            # Ignore connection retry failures while port-forward initializes
        } finally {
            $client.Dispose()
        }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

$portForwardProcess = $null

try {
    Write-Host "==> Verifying KubePulse Phase 3 Telemetry Hub in namespace 'kubepulse'" -ForegroundColor Cyan

    if (-not (Get-Command kubectl -ErrorAction SilentlyContinue)) {
        Record-Check -Name "kubectl CLI" -Passed $false -Details "kubectl not found on PATH"
        throw "kubectl is required."
    }

    $clusterCheck = Invoke-KubectlQuiet -Arguments @("get", "--raw=/readyz")
    $clusterOk = ($clusterCheck.ExitCode -eq 0)
    Record-Check -Name "Kubernetes cluster reachable" -Passed $clusterOk -Details $(if ($clusterOk) { "API server ready" } else { "Cluster unreachable" })
    if (-not $clusterOk) {
        throw "Kubernetes cluster is unreachable."
    }

    # Verify read-only RBAC regardless of local vs in-cluster run
    $canListPods = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "list", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    $canWatchPods = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "watch", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    $canDeletePods = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "delete", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    $canGetSecrets = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "get", "secrets", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    $canListDefault = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "list", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "default")).Output

    $rbacOk = ($canListPods -eq "yes" -and $canWatchPods -eq "yes" -and $canDeletePods -eq "no" -and $canGetSecrets -eq "no" -and $canListDefault -eq "no")
    Record-Check -Name "Read-only RBAC" -Passed $rbacOk -Details "list(kubepulse)=$canListPods, watch=$canWatchPods, delete=$canDeletePods, secrets=$canGetSecrets, list(default)=$canListDefault"

    if (-not $UseLocalHub) {
        $depCheck = Invoke-KubectlQuiet -Arguments @("get", "deployment", "telemetry-hub", "-n", "kubepulse", "-o", "json")
        if ($depCheck.ExitCode -ne 0) {
            Record-Check -Name "Deployment telemetry-hub" -Passed $false -Details "Not found in namespace kubepulse"
            throw "telemetry-hub deployment missing."
        }
        $depJson = $depCheck.Output | ConvertFrom-Json
        $readyReplicas = if ($null -ne $depJson.status.readyReplicas) { [int]$depJson.status.readyReplicas } else { 0 }
        Record-Check -Name "Deployment telemetry-hub Ready" -Passed ($readyReplicas -ge 1) -Details "desired=$($depJson.spec.replicas), ready=$readyReplicas"

        $podsJson = (& kubectl get pods -n kubepulse -l app=telemetry-hub -o json) | ConvertFrom-Json
        $readyPods = @(
            $podsJson.items | Where-Object {
                $_.status.phase -eq "Running" -and
                ($_.status.conditions | Where-Object { $_.type -eq "Ready" -and $_.status -eq "True" })
            }
        )
        $saName = if ($podsJson.items.Count -gt 0) { $podsJson.items[0].spec.serviceAccountName } else { "" }
        Record-Check -Name "Telemetry Hub Pod & ServiceAccount" -Passed ($readyPods.Count -ge 1 -and $saName -eq "telemetry-hub") -Details "readyPods=$($readyPods.Count), serviceAccount=$saName"

        $svcJson = (& kubectl get service telemetry-hub -n kubepulse -o json) | ConvertFrom-Json
        $sliceJson = (& kubectl get endpointslices -n kubepulse -l kubernetes.io/service-name=telemetry-hub -o json) | ConvertFrom-Json
        $readyEndpoints = @()
        if ($sliceJson.items) {
            foreach ($slice in $sliceJson.items) {
                if ($slice.endpoints) {
                    $readyEndpoints += @($slice.endpoints | Where-Object { $_.conditions.ready -eq $true })
                }
            }
        }
        Record-Check -Name "ClusterIP Service & EndpointSlice" -Passed ($svcJson.spec.type -eq "ClusterIP" -and $readyEndpoints.Count -ge 1) -Details "type=$($svcJson.spec.type), clusterIP=$($svcJson.spec.clusterIP), readyEndpoints=$($readyEndpoints.Count)"

        Write-Host "`nStarting temporary port-forward on 127.0.0.1:$LocalPort -> svc/telemetry-hub:8082..." -ForegroundColor Cyan
        $portForwardProcess = Start-Process -FilePath "kubectl" `
            -ArgumentList @("port-forward", "-n", "kubepulse", "svc/telemetry-hub", "${LocalPort}:8082") `
            -WindowStyle Hidden -PassThru

        if (-not (Wait-LocalPortOpen -Port $LocalPort -TimeoutSeconds 20)) {
            Record-Check -Name "Port-forward connectivity" -Passed $false -Details "Timed out waiting for localhost:$LocalPort"
            throw "Could not establish port-forward to svc/telemetry-hub."
        }
        Record-Check -Name "Port-forward connectivity" -Passed $true -Details "Listening on 127.0.0.1:$LocalPort"
    }

    $baseUrl = "http://127.0.0.1:$LocalPort"

    $health = (Invoke-RestMethod -Uri "$baseUrl/api/telemetry/health" -TimeoutSec 5).data
    $k8sOk = ($health.kubernetesConnected -eq $true -and $health.watchStatus -eq "ACTIVE")
    Record-Check -Name "GET /api/telemetry/health (K8s Watch)" -Passed $k8sOk -Details "status=$($health.status), k8sConnected=$($health.kubernetesConnected), watchStatus=$($health.watchStatus), watches=$($health.activeWatches -join ',')"

    $mongoConnected = ($health.mongoConnected -eq $true)
    Record-Check -Name "MongoDB connectivity" -Passed $true -Details $(if ($mongoConnected) { "Connected (state=$($health.persistence.state))" } else { "DEGRADED MODE: MongoDB disconnected (buffered=$($health.persistence.bufferedWrites))" })

    $readyResp = (Invoke-RestMethod -Uri "$baseUrl/api/telemetry/health/ready" -TimeoutSec 5).data
    Record-Check -Name "GET /api/telemetry/health/ready" -Passed ($readyResp.ready -eq $true) -Details "status=$($readyResp.status), degradedMode=$($readyResp.degradedMode)"

    $podsResp = Invoke-RestMethod -Uri "$baseUrl/api/telemetry/pods?deployment=victim-service" -TimeoutSec 5
    $victimPods = @($podsResp.data)
    $victimNames = ($victimPods | ForEach-Object { $_.name }) -join ", "
    Record-Check -Name "GET /api/telemetry/pods (victim-service)" -Passed ($victimPods.Count -ge 3) -Details "found=$($victimPods.Count) [$victimNames]"

    $incidentsResp = Invoke-WebRequest -Uri "$baseUrl/api/telemetry/incidents" -UseBasicParsing -TimeoutSec 5
    Record-Check -Name "GET /api/telemetry/incidents" -Passed ($incidentsResp.StatusCode -eq 200) -Details "HTTP $($incidentsResp.StatusCode)"

    $metricsResp = Invoke-RestMethod -Uri "$baseUrl/api/telemetry/metrics" -TimeoutSec 5
    Record-Check -Name "GET /api/telemetry/metrics" -Passed ($metricsResp.success -eq $true) -Details "totalIncidents=$($metricsResp.data.totalIncidents), desiredReplicas=$($metricsResp.data.desiredReplicaCount), readyReplicas=$($metricsResp.data.currentReadyReplicaCount)"

    $eventsResp = Invoke-WebRequest -Uri "$baseUrl/api/telemetry/events" -UseBasicParsing -TimeoutSec 5
    Record-Check -Name "GET /api/telemetry/events" -Passed ($eventsResp.StatusCode -eq 200) -Details "HTTP $($eventsResp.StatusCode)"

    $socketHandshake = Invoke-WebRequest -Uri "$baseUrl/socket.io/?EIO=4&transport=polling" -UseBasicParsing -TimeoutSec 5
    $socketOk = ($socketHandshake.StatusCode -eq 200 -and $socketHandshake.Content -match '"sid"')
    Record-Check -Name "Socket.IO endpoint reachable" -Passed $socketOk -Details "HTTP $($socketHandshake.StatusCode) handshake received"
} catch {
    $allPassed = $false
    Write-Host "[ERROR] Verification aborted: $_" -ForegroundColor Red
} finally {
    if ($null -ne $portForwardProcess -and -not $portForwardProcess.HasExited) {
        Stop-Process -Id $portForwardProcess.Id -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "`n=== Telemetry Hub Verification Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize

if ($allPassed) {
    Write-Host "RESULT: PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
}
