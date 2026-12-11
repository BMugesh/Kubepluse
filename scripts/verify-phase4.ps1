[CmdletBinding()]
param(
    [switch]$UseLocalStack,
    [string]$ChaosBaseUrl = "http://127.0.0.1:8081",
    [string]$TelemetryBaseUrl = "http://127.0.0.1:8082",
    [string]$RemediationBaseUrl = "http://127.0.0.1:8083"
)

$ErrorActionPreference = 'Stop'
$results = New-Object System.Collections.Generic.List[object]
$allPassed = $true
$pfProcs = New-Object System.Collections.Generic.List[System.Diagnostics.Process]

function Record-Check {
    param([string]$Name, [bool]$Passed, [string]$Details)
    if (-not $Passed) { $script:allPassed = $false }
    $label = if ($Passed) { "PASS" } else { "FAIL" }
    $color = if ($Passed) { "Green" } else { "Red" }
    Write-Host "[$label] $Name - $Details" -ForegroundColor $color
    $results.Add([pscustomobject]@{ Check = $Name; Status = $label; Details = $Details })
}

function Invoke-KubectlQuiet {
    param([string[]]$Arguments)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & kubectl @Arguments 2>&1
        return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = ($out | Out-String).Trim() }
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Wait-LocalPortOpen {
    param([int]$Port, [int]$TimeoutSeconds = 20)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(250, $false) -and $client.Connected) {
                $client.EndConnect($iar)
                return $true
            }
        } catch {} finally { $client.Dispose() }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

try {
    Write-Host "==> Verifying KubePulse Phase 4 Architecture, RBAC & Live Endpoints" -ForegroundColor Cyan

    $clusterCheck = Invoke-KubectlQuiet -Arguments @("get", "--raw=/readyz")
    Record-Check -Name "Kubernetes API server" -Passed ($clusterCheck.ExitCode -eq 0) -Details $(if ($clusterCheck.ExitCode -eq 0) { "readyz OK" } else { $clusterCheck.Output })
    if ($clusterCheck.ExitCode -ne 0) { throw "Cluster unreachable" }

    $repoRoot = Split-Path -Parent $PSScriptRoot
    $kustomizeOut = Invoke-KubectlQuiet -Arguments @("kustomize", (Join-Path $repoRoot "k8s"))
    Record-Check -Name "Kustomize manifests build cleanly" -Passed ($kustomizeOut.ExitCode -eq 0) -Details $(if ($kustomizeOut.ExitCode -eq 0) { "kubectl kustomize k8s valid" } else { $kustomizeOut.Output })

    # Least-privilege RBAC security audit across all 3 backend ServiceAccounts
    $thListPodsKp = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "list", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    $thListPodsDef = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "list", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "default")).Output
    $thDeletePodsKp = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "delete", "pods", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    $thListNodesRaw = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "list", "nodes", "--as=system:serviceaccount:kubepulse:telemetry-hub")).Output
    $thListNodes = ($thListNodesRaw -split "`r?`n" | Where-Object { $_.Trim() -match '^(yes|no)$' } | Select-Object -Last 1).Trim()
    $thSecrets = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "get", "secrets", "--as=system:serviceaccount:kubepulse:telemetry-hub", "-n", "kubepulse")).Output
    Record-Check -Name "RBAC: telemetry-hub least privilege" -Passed ($thListPodsKp -eq "yes" -and $thListNodes -eq "yes" -and $thDeletePodsKp -eq "no" -and $thListPodsDef -eq "no" -and $thSecrets -eq "no") -Details "listPods(kubepulse)=$thListPodsKp, listNodes=$thListNodes, deletePods=$thDeletePodsKp, listPods(default)=$thListPodsDef, secrets=$thSecrets"

    $ceDelPodsKp = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "delete", "pods", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "kubepulse")).Output
    $ceDelPodsKs = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "delete", "pods", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "kube-system")).Output
    $ceSecrets = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "get", "secrets", "--as=system:serviceaccount:kubepulse:chaos-engine", "-n", "kubepulse")).Output
    Record-Check -Name "RBAC: chaos-engine scoped blast radius" -Passed ($ceDelPodsKp -eq "yes" -and $ceDelPodsKs -eq "no" -and $ceSecrets -eq "no") -Details "deletePods(kubepulse)=$ceDelPodsKp, deletePods(kube-system)=$ceDelPodsKs, secrets=$ceSecrets"

    $rePatchDepKp = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "patch", "deployments", "--as=system:serviceaccount:kubepulse:remediation-engine", "-n", "kubepulse")).Output
    $rePatchDepKs = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "patch", "deployments", "--as=system:serviceaccount:kubepulse:remediation-engine", "-n", "kube-system")).Output
    $reSecrets = (Invoke-KubectlQuiet -Arguments @("auth", "can-i", "get", "secrets", "--as=system:serviceaccount:kubepulse:remediation-engine", "-n", "kubepulse")).Output
    Record-Check -Name "RBAC: remediation-engine scoped recovery" -Passed ($rePatchDepKp -eq "yes" -and $rePatchDepKs -eq "no" -and $reSecrets -eq "no") -Details "patchDeploy(kubepulse)=$rePatchDepKp, patchDeploy(kube-system)=$rePatchDepKs, secrets=$reSecrets"

    if (-not $UseLocalStack) {
        $pfSpecs = @(
            @{ Svc = "chaos-engine"; Remote = 8081; Local = 18081 },
            @{ Svc = "telemetry-hub"; Remote = 8082; Local = 18082 },
            @{ Svc = "remediation-engine"; Remote = 8083; Local = 18083 }
        )
        foreach ($spec in $pfSpecs) {
            $p = Start-Process -FilePath "kubectl" -ArgumentList @("port-forward", "-n", "kubepulse", "svc/$($spec.Svc)", "$($spec.Local):$($spec.Remote)") -PassThru -WindowStyle Hidden
            $pfProcs.Add($p)
            if (-not (Wait-LocalPortOpen -Port $spec.Local -TimeoutSeconds 20)) {
                throw "Port-forward failed for $($spec.Svc)"
            }
        }
        $ChaosBaseUrl = "http://127.0.0.1:18081"
        $TelemetryBaseUrl = "http://127.0.0.1:18082"
        $RemediationBaseUrl = "http://127.0.0.1:18083"
    }

    $thHealth = (Invoke-RestMethod -Uri "$TelemetryBaseUrl/api/telemetry/health" -TimeoutSec 10).data
    Record-Check -Name "Telemetry Hub health" -Passed ($thHealth.kubernetesConnected -eq $true) -Details "status=$($thHealth.status), k8s=$($thHealth.kubernetesConnected), mongo=$($thHealth.mongoConnected)"

    $nodesResp = Invoke-RestMethod -Uri "$TelemetryBaseUrl/api/telemetry/nodes" -TimeoutSec 10
    Record-Check -Name "Cluster Node telemetry" -Passed ($nodesResp.meta.total -ge 1) -Details "nodes=$($nodesResp.meta.total), ready=$($nodesResp.meta.readyCount)"

    $resources = (Invoke-RestMethod -Uri "$TelemetryBaseUrl/api/telemetry/resources" -TimeoutSec 10).data
    $nsResp = Invoke-RestMethod -Uri "$TelemetryBaseUrl/api/telemetry/namespaces" -TimeoutSec 10
    $depResp = Invoke-RestMethod -Uri "$TelemetryBaseUrl/api/telemetry/deployments" -TimeoutSec 10
    Record-Check -Name "Resource observability endpoint" -Passed ($resources.nodes.Count -ge 1 -and $nsResp.meta.total -ge 1 -and $depResp.meta.total -ge 1) -Details "namespaces=$($nsResp.meta.total), deployments=$($depResp.meta.total), podMetrics=$($resources.pods.Count), metricsAvailable=$($resources.metricsServerAvailable)"

    $ceCaps = Invoke-RestMethod -Uri "$ChaosBaseUrl/api/chaos/scenarios/capabilities" -TimeoutSec 10
    $netCap = $ceCaps | Where-Object { $_.type -eq "NETWORK_DISRUPTION" }
    Record-Check -Name "Chaos capabilities & honest CNI support" -Passed ($ceCaps.Count -ge 7 -and $netCap.supported -eq $false) -Details "totalScenarios=$($ceCaps.Count), networkDisruptionSupported=$($netCap.supported)"

    $reHealth = (Invoke-RestMethod -Uri "$RemediationBaseUrl/api/remediation/health" -TimeoutSec 10).data
    Record-Check -Name "Remediation Engine health" -Passed ($reHealth.status -eq "UP" -or $reHealth.status -eq "DEGRADED") -Details "status=$($reHealth.status), telemetryConnected=$($reHealth.telemetryConnected), mongoConnected=$($reHealth.mongoConnected)"

    $rePolicies = (Invoke-RestMethod -Uri "$RemediationBaseUrl/api/remediation/policies" -TimeoutSec 10).data
    Record-Check -Name "Remediation Policy config loaded" -Passed ($rePolicies.allowedNamespaces -contains "kubepulse-test") -Details "autoHeal=$($rePolicies.autoHealEnabled), maxRetries=$($rePolicies.maxRetriesPerResource)"
} catch {
    Record-Check -Name "Verification runtime" -Passed $false -Details $_.Exception.Message
} finally {
    foreach ($p in $pfProcs) {
        if ($null -ne $p -and -not $p.HasExited) {
            Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "`n=== Phase 4 Verification Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize
if ($allPassed) {
    Write-Host "RESULT: PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
}
