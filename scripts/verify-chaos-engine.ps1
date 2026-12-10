[CmdletBinding()]
param(
    [int]$LocalPort = 18081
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
    $statusLabel = if ($Passed) { "PASS" } else { "FAIL" }
    $color = if ($Passed) { "Green" } else { "Red" }
    Write-Host "[$statusLabel] $Name - $Details" -ForegroundColor $color
    $results.Add([pscustomobject]@{
        Check   = $Name
        Status  = $statusLabel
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
    Write-Host "==> Verifying KubePulse Phase 2 Chaos Engine in namespace 'kubepulse'" -ForegroundColor Cyan

    if (-not (Get-Command kubectl -ErrorAction SilentlyContinue)) {
        Record-Check -Name "kubectl CLI" -Passed $false -Details "kubectl not found on PATH"
        throw "kubectl is required."
    }

    $clusterCheck = Invoke-KubectlQuiet -Arguments @("get", "--raw=/readyz")
    $clusterOk = ($clusterCheck.ExitCode -eq 0)
    Record-Check -Name "Kubernetes cluster reachable" -Passed $clusterOk -Details $(if ($clusterOk) { "API server ready" } else { "Cluster unreachable" })
    if (-not $clusterOk) {
        throw "Kubernetes cluster is not reachable."
    }

    # 1. Deployment health
    $depCheck = Invoke-KubectlQuiet -Arguments @("get", "deployment", "chaos-engine", "-n", "kubepulse", "-o", "json")
    if ($depCheck.ExitCode -ne 0) {
        Record-Check -Name "Deployment chaos-engine" -Passed $false -Details "Not found in namespace kubepulse"
        throw "chaos-engine deployment missing."
    }
    $depJson = $depCheck.Output | ConvertFrom-Json
    $readyReplicas = if ($null -ne $depJson.status.readyReplicas) { [int]$depJson.status.readyReplicas } else { 0 }
    $desiredReplicas = [int]$depJson.spec.replicas
    Record-Check -Name "Deployment chaos-engine Ready" -Passed ($readyReplicas -eq $desiredReplicas -and $readyReplicas -ge 1) -Details "desired=$desiredReplicas, ready=$readyReplicas"

    # 2. Pod & ServiceAccount check
    $podsJson = (& kubectl get pods -n kubepulse -l app=chaos-engine -o json) | ConvertFrom-Json
    $readyPods = @(
        $podsJson.items | Where-Object {
            $_.status.phase -eq "Running" -and
            ($_.status.conditions | Where-Object { $_.type -eq "Ready" -and $_.status -eq "True" })
        }
    )
    $saName = if ($podsJson.items.Count -gt 0) { $podsJson.items[0].spec.serviceAccountName } else { "" }
    Record-Check -Name "Chaos Engine Pod & ServiceAccount" -Passed ($readyPods.Count -ge 1 -and $saName -eq "chaos-engine") -Details "readyPods=$($readyPods.Count), serviceAccount=$saName"

    # 3. Least-privilege RBAC checks
    $canDeleteTarget = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "delete", "pods", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "kubepulse")).Output
    $canGetDeploy = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "get", "deployments", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "kubepulse")).Output
    $canDeleteDefault = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "delete", "pods", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "default")).Output
    $canReadSecrets = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "get", "secrets", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "kubepulse")).Output
    $rbacOk = ($canDeleteTarget -eq "yes" -and $canGetDeploy -eq "yes" -and $canDeleteDefault -eq "no" -and $canReadSecrets -eq "no")
    Record-Check -Name "Least-privilege RBAC" -Passed $rbacOk -Details "deletePods(kubepulse)=$canDeleteTarget, getDeployments=$canGetDeploy, deletePods(default)=$canDeleteDefault, getSecrets=$canReadSecrets"

    # 4. ClusterIP Service & EndpointSlice check
    $svcJson = (& kubectl get service chaos-engine -n kubepulse -o json) | ConvertFrom-Json
    $sliceJson = (& kubectl get endpointslices -n kubepulse -l kubernetes.io/service-name=chaos-engine -o json) | ConvertFrom-Json
    $readyEndpoints = @()
    if ($sliceJson.items) {
        foreach ($slice in $sliceJson.items) {
            if ($slice.endpoints) {
                $readyEndpoints += @($slice.endpoints | Where-Object { $_.conditions.ready -eq $true })
            }
        }
    }
    Record-Check -Name "ClusterIP Service & EndpointSlice" -Passed ($svcJson.spec.type -eq "ClusterIP" -and $readyEndpoints.Count -ge 1) -Details "type=$($svcJson.spec.type), clusterIP=$($svcJson.spec.clusterIP), readyEndpoints=$($readyEndpoints.Count)"

    # 5. Port-forward & REST API verification (read-only endpoints; no destructive action)
    Write-Host "`nStarting temporary port-forward on 127.0.0.1:$LocalPort -> svc/chaos-engine:8081..." -ForegroundColor Cyan
    $portForwardProcess = Start-Process -FilePath "kubectl" `
        -ArgumentList @("port-forward", "-n", "kubepulse", "svc/chaos-engine", "${LocalPort}:8081") `
        -WindowStyle Hidden -PassThru

    if (-not (Wait-LocalPortOpen -Port $LocalPort -TimeoutSeconds 20)) {
        Record-Check -Name "Port-forward connectivity" -Passed $false -Details "Timed out waiting for localhost:$LocalPort"
        throw "Could not establish port-forward to svc/chaos-engine."
    }
    Record-Check -Name "Port-forward connectivity" -Passed $true -Details "Listening on 127.0.0.1:$LocalPort"

    $baseUrl = "http://127.0.0.1:$LocalPort"

    $actuatorHealth = Invoke-RestMethod -Uri "$baseUrl/actuator/health" -TimeoutSec 5
    Record-Check -Name "GET /actuator/health" -Passed ($actuatorHealth.status -eq "UP") -Details "status=$($actuatorHealth.status), groups=$($actuatorHealth.groups -join ',')"

    $chaosHealth = Invoke-RestMethod -Uri "$baseUrl/api/chaos/health" -TimeoutSec 5
    $chaosHealthOk = ($chaosHealth.kubernetesConnected -eq $true -and $chaosHealth.deploymentAvailable -eq $true -and $chaosHealth.targetNamespace -eq "kubepulse")
    Record-Check -Name "GET /api/chaos/health" -Passed $chaosHealthOk -Details "status=$($chaosHealth.status), k8sConnected=$($chaosHealth.kubernetesConnected), deploymentAvailable=$($chaosHealth.deploymentAvailable), readyReplicas=$($chaosHealth.readyReplicas)"

    $discovery = Invoke-RestMethod -Uri "$baseUrl/api/chaos/pods" -TimeoutSec 5
    $discoveryOk = ($discovery.namespace -eq "kubepulse" -and $discovery.totalPods -ge 3 -and $discovery.readyPods -ge 3 -and $discovery.eligiblePods -ge 3)
    $names = ($discovery.pods | ForEach-Object { $_.name }) -join ", "
    Record-Check -Name "GET /api/chaos/pods" -Passed $discoveryOk -Details "total=$($discovery.totalPods), ready=$($discovery.readyPods), eligible=$($discovery.eligiblePods) [$names]"

    $historyResp = Invoke-WebRequest -Uri "$baseUrl/api/chaos/experiments" -UseBasicParsing -TimeoutSec 5
    Record-Check -Name "GET /api/chaos/experiments" -Passed ($historyResp.StatusCode -eq 200) -Details "HTTP $($historyResp.StatusCode)"
} catch {
    $allPassed = $false
    Write-Host "[ERROR] Verification aborted: $_" -ForegroundColor Red
} finally {
    if ($null -ne $portForwardProcess -and -not $portForwardProcess.HasExited) {
        Stop-Process -Id $portForwardProcess.Id -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "`n=== Chaos Engine Verification Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize

if ($allPassed) {
    Write-Host "RESULT: PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
}
