[CmdletBinding()]
param(
    [int]$LocalPort = 18080,
    [int]$SampleRequests = 5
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
            # Ignore connection errors while port-forward initializes
        } finally {
            $client.Dispose()
        }
        Start-Sleep -Milliseconds 250
    }
    return $false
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

function Invoke-JsonEndpoint {
    param([string]$Uri)
    return Invoke-RestMethod -Uri $Uri -Method Get -TimeoutSec 5
}

$portForwardProcess = $null

try {
    Write-Host "==> Verifying KubePulse Phase 1 deployment in namespace 'kubepulse'" -ForegroundColor Cyan

    # 0. Kubernetes cluster reachability check
    if (-not (Get-Command kubectl -ErrorAction SilentlyContinue)) {
        Record-Check -Name "kubectl CLI" -Passed $false -Details "kubectl not found on PATH"
        throw "kubectl is required to verify the cluster."
    }
    $clusterCheck = Invoke-KubectlQuiet -Arguments @("get", "--raw=/readyz")
    $clusterOk = ($clusterCheck.ExitCode -eq 0)
    Record-Check -Name "Kubernetes cluster reachable" -Passed $clusterOk -Details $(if ($clusterOk) { "API server ready" } else { "Cluster not running or unreachable (run scripts/setup.ps1 and scripts/deploy.ps1)" })
    if (-not $clusterOk) {
        throw "Kubernetes API server is unreachable."
    }

    # 1. Namespace check
    $nsCheck = Invoke-KubectlQuiet -Arguments @("get", "namespace", "kubepulse", "-o", "json")
    $nsExists = ($nsCheck.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($nsCheck.Output))
    Record-Check -Name "Namespace kubepulse" -Passed $nsExists -Details $(if ($nsExists) { "Exists" } else { "Not found" })
    if (-not $nsExists) {
        throw "Namespace 'kubepulse' does not exist. Run scripts/deploy.ps1 first."
    }

    # 2. Deployment replica check
    $depJson = (& kubectl get deployment victim-service -n kubepulse -o json) | ConvertFrom-Json
    $desired = [int]$depJson.spec.replicas
    $ready = if ($null -ne $depJson.status.readyReplicas) { [int]$depJson.status.readyReplicas } else { 0 }
    $available = if ($null -ne $depJson.status.availableReplicas) { [int]$depJson.status.availableReplicas } else { 0 }
    $replicasOk = ($desired -eq 3 -and $ready -eq 3 -and $available -eq 3)
    Record-Check -Name "Deployment replicas (3/3 Ready)" -Passed $replicasOk -Details "desired=$desired, ready=$ready, available=$available"

    # 3. Individual pods Ready check
    $podsJson = (& kubectl get pods -n kubepulse -l app=victim-service -o json) | ConvertFrom-Json
    $readyPods = @(
        $podsJson.items | Where-Object {
            $_.status.phase -eq "Running" -and
            ($_.status.conditions | Where-Object { $_.type -eq "Ready" -and $_.status -eq "True" })
        }
    )
    $podsOk = ($readyPods.Count -eq 3)
    $podNames = ($podsJson.items | ForEach-Object { $_.metadata.name }) -join ", "
    Record-Check -Name "Pods Running & Ready" -Passed $podsOk -Details "$($readyPods.Count)/$($podsJson.items.Count) ready ($podNames)"

    # 4. ClusterIP Service & EndpointSlice check
    $svcJson = (& kubectl get service victim-service -n kubepulse -o json) | ConvertFrom-Json
    $sliceJson = (& kubectl get endpointslices -n kubepulse -l kubernetes.io/service-name=victim-service -o json) | ConvertFrom-Json
    $readyEndpoints = @()
    if ($sliceJson.items) {
        foreach ($slice in $sliceJson.items) {
            if ($slice.endpoints) {
                $readyEndpoints += @($slice.endpoints | Where-Object { $_.conditions.ready -eq $true })
            }
        }
    }
    $svcOk = ($svcJson.spec.type -eq "ClusterIP" -and $readyEndpoints.Count -eq 3)
    Record-Check -Name "ClusterIP Service & Endpoints" -Passed $svcOk -Details "type=$($svcJson.spec.type), clusterIP=$($svcJson.spec.clusterIP), readyEndpoints=$($readyEndpoints.Count)"

    # 5. Port-forward & HTTP API verification
    Write-Host "`nStarting temporary port-forward on 127.0.0.1:$LocalPort -> svc/victim-service:80..." -ForegroundColor Cyan
    $portForwardProcess = Start-Process -FilePath "kubectl" `
        -ArgumentList @("port-forward", "-n", "kubepulse", "svc/victim-service", "${LocalPort}:80") `
        -WindowStyle Hidden -PassThru

    if (-not (Wait-LocalPortOpen -Port $LocalPort -TimeoutSeconds 20)) {
        Record-Check -Name "Port-forward connectivity" -Passed $false -Details "Timed out waiting for localhost:$LocalPort"
        throw "Could not establish port-forward to svc/victim-service."
    }
    Record-Check -Name "Port-forward connectivity" -Passed $true -Details "Listening on 127.0.0.1:$LocalPort"

    $baseUrl = "http://127.0.0.1:$LocalPort"

    $info = Invoke-JsonEndpoint -Uri "$baseUrl/api/info"
    $infoOk = ($info.applicationName -eq "victim-service" -and $info.status -eq "UP" -and -not [string]::IsNullOrWhiteSpace($info.hostname))
    Record-Check -Name "GET /api/info" -Passed $infoOk -Details "app=$($info.applicationName), status=$($info.status), hostname=$($info.hostname), version=$($info.version)"

    $hello = Invoke-JsonEndpoint -Uri "$baseUrl/api/hello"
    $helloOk = (-not [string]::IsNullOrWhiteSpace($hello.message) -and -not [string]::IsNullOrWhiteSpace($hello.hostname))
    Record-Check -Name "GET /api/hello" -Passed $helloOk -Details "message='$($hello.message)', hostname=$($hello.hostname)"

    $status = Invoke-JsonEndpoint -Uri "$baseUrl/api/status"
    $statusOk = ($status.status -eq "UP" -and $status.livenessState -eq "CORRECT" -and $status.readinessState -eq "ACCEPTING_TRAFFIC")
    Record-Check -Name "GET /api/status" -Passed $statusOk -Details "status=$($status.status), liveness=$($status.livenessState), readiness=$($status.readinessState)"

    $health = Invoke-JsonEndpoint -Uri "$baseUrl/actuator/health"
    $hasGroups = ($health.groups -contains "liveness" -and $health.groups -contains "readiness")
    $healthOk = ($health.status -eq "UP" -and $hasGroups)
    Record-Check -Name "GET /actuator/health" -Passed $healthOk -Details "status=$($health.status), groups=$($health.groups -join ',')"

    $liveness = Invoke-JsonEndpoint -Uri "$baseUrl/actuator/health/liveness"
    Record-Check -Name "GET /actuator/health/liveness" -Passed ($liveness.status -eq "UP") -Details "status=$($liveness.status)"

    $readiness = Invoke-JsonEndpoint -Uri "$baseUrl/actuator/health/readiness"
    Record-Check -Name "GET /actuator/health/readiness" -Passed ($readiness.status -eq "UP") -Details "status=$($readiness.status)"

    $observedHosts = New-Object System.Collections.Generic.HashSet[string]
    $sampleFailures = 0
    for ($i = 1; $i -le $SampleRequests; $i++) {
        try {
            $sample = Invoke-JsonEndpoint -Uri "$baseUrl/api/info"
            if (-not [string]::IsNullOrWhiteSpace($sample.hostname)) {
                [void]$observedHosts.Add($sample.hostname)
            } else {
                $sampleFailures++
            }
        } catch {
            $sampleFailures++
        }
    }
    $samplesOk = ($sampleFailures -eq 0 -and $observedHosts.Count -ge 1)
    Record-Check -Name "Repeated /api/info hostnames ($SampleRequests calls)" -Passed $samplesOk -Details "failures=$sampleFailures, observedHosts=$($observedHosts -join ', ')"
} catch {
    $allPassed = $false
    Write-Host "[ERROR] Verification aborted: $_" -ForegroundColor Red
} finally {
    if ($null -ne $portForwardProcess -and -not $portForwardProcess.HasExited) {
        Stop-Process -Id $portForwardProcess.Id -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "`n=== Verification Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize

if ($allPassed) {
    Write-Host "RESULT: PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
}
