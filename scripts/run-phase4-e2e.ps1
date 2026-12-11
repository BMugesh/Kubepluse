[CmdletBinding()]
param(
    [string]$ChaosUrl = "http://127.0.0.1:8081",
    [string]$TelemetryUrl = "http://127.0.0.1:8082",
    [string]$RemediationUrl = "http://127.0.0.1:8083"
)

$ErrorActionPreference = 'Stop'
$results = New-Object System.Collections.Generic.List[object]
$allPassed = $true

function Record-Step {
    param([string]$TestId, [bool]$Passed, [string]$Evidence)
    if (-not $Passed) { $script:allPassed = $false }
    $tag = if ($Passed) { "PASS" } else { "FAIL" }
    $color = if ($Passed) { "Green" } else { "Red" }
    Write-Host "[$tag] $TestId - $Evidence" -ForegroundColor $color
    $results.Add([pscustomobject]@{ Test = $TestId; Status = $tag; Evidence = $Evidence })
}

try {
    Write-Host "==> Running Phase 4 Live Minikube Tests 1-8 against isolated namespace 'kubepulse-test'" -ForegroundColor Cyan

    # Apply disposable test namespace + RBAC
    & kubectl apply -f (Join-Path (Split-Path -Parent $PSScriptRoot) "k8s\test-namespace.yaml") | Out-Null

    # Create disposable healthy victim deployment in kubepulse-test
    $baselineYaml = @"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: disposable-victim
  namespace: kubepulse-test
  labels:
    app: disposable-victim
spec:
  replicas: 2
  selector:
    matchLabels:
      app: disposable-victim
  template:
    metadata:
      labels:
        app: disposable-victim
    spec:
      containers:
        - name: victim
          image: victim-service:1.0.0
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8080
          readinessProbe:
            httpGet:
              path: /actuator/health/readiness
              port: 8080
            initialDelaySeconds: 15
            periodSeconds: 3
          resources:
            requests:
              cpu: 100m
              memory: 128Mi
            limits:
              cpu: 500m
              memory: 256Mi
"@
    $baselineYaml | kubectl apply -f - | Out-Null
    & kubectl rollout status deployment/disposable-victim -n kubepulse-test --timeout=120s | Out-Null

    # TEST 1 - HEALTHY BASELINE
    Start-Sleep -Seconds 3
    $pods = (Invoke-RestMethod -Uri "$TelemetryUrl/api/telemetry/pods?namespace=kubepulse-test" -TimeoutSec 10).data
    $readyTestPods = @($pods | Where-Object { $_.name -like "disposable-victim*" -and $_.ready -eq $true })
    Record-Step -TestId "TEST 1 - HEALTHY BASELINE" -Passed ($readyTestPods.Count -eq 2) -Evidence "disposable-victim Ready pods=$($readyTestPods.Count)/2"

    # TEST 2 - FAILURE INJECTION (Replica Disruption without Chaos Auto-Restore so Remediation Engine heals)
    $chaosBody = @{
        type = "REPLICA_DISRUPTION"
        targetNamespace = "kubepulse-test"
        targetDeployment = "disposable-victim"
        targetReplicas = 1
        durationSeconds = 30
        autoRestore = $false
        confirmDestructive = $true
        reason = "Phase 4 E2E Verification Test 2"
    } | ConvertTo-Json
    $scenarioResp = Invoke-RestMethod -Uri "$ChaosUrl/api/chaos/scenarios" -Method Post -ContentType "application/json" -Body $chaosBody -TimeoutSec 15
    Record-Step -TestId "TEST 2 - FAILURE INJECTION" -Passed ($null -ne $scenarioResp.scenarioId) -Evidence "scenarioId=$($scenarioResp.scenarioId), status=$($scenarioResp.status), note=$($scenarioResp.message)"

    # Wait for Telemetry Hub detection & Remediation Engine autonomous recovery
    $detectedFailure = $null
    $succeededRem = $null
    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        $fResp = (Invoke-RestMethod -Uri "$TelemetryUrl/api/telemetry/failures?namespace=kubepulse-test&limit=50" -TimeoutSec 10).data
        $detectedFailure = $fResp | Where-Object { $_.resourceName -eq "disposable-victim" -and $_.category -eq "DEPLOYMENT_REPLICA_MISMATCH" } | Select-Object -First 1
        $rResp = (Invoke-RestMethod -Uri "$RemediationUrl/api/remediation/executions?limit=50" -TimeoutSec 10).data
        $succeededRem = $rResp | Where-Object { $_.namespace -eq "kubepulse-test" -and $_.targetName -eq "disposable-victim" -and $_.status -eq "SUCCEEDED" } | Select-Object -First 1
        if ($detectedFailure -and $succeededRem) {
            break
        }
    }

    Record-Step -TestId "TEST 3 - FAILURE DETECTION" -Passed ($null -ne $detectedFailure) -Evidence $(if ($detectedFailure) { "failureId=$($detectedFailure.failureId), category=$($detectedFailure.category), status=$($detectedFailure.status)" } else { "No DEPLOYMENT_REPLICA_MISMATCH detected" })
    Record-Step -TestId "TEST 4 - REMEDIATION" -Passed ($null -ne $succeededRem) -Evidence $(if ($succeededRem) { "remediationId=$($succeededRem.remediationId), strategy=$($succeededRem.strategy), durationMs=$($succeededRem.durationMs)" } else { "No SUCCEEDED remediation recorded" })

    # TEST 5 - RECOVERY VERIFICATION
    $depNow = (& kubectl get deployment disposable-victim -n kubepulse-test -o json) | ConvertFrom-Json
    Record-Step -TestId "TEST 5 - RECOVERY VERIFICATION" -Passed ([int]$depNow.spec.replicas -ge 2 -and [int]$depNow.status.readyReplicas -ge 2) -Evidence "spec.replicas=$($depNow.spec.replicas), status.readyReplicas=$($depNow.status.readyReplicas)"

    # TEST 6 & 7 - TELEMETRY & AUDIT TRAIL
    $metricsNow = (Invoke-RestMethod -Uri "$TelemetryUrl/api/telemetry/metrics" -TimeoutSec 10).data
    $remPersisted = Invoke-RestMethod -Uri "$TelemetryUrl/api/telemetry/remediations?limit=50" -TimeoutSec 10
    Record-Step -TestId "TEST 6 - TELEMETRY" -Passed ($metricsNow.remediationSucceeded -ge 1) -Evidence "openFailures=$($metricsNow.openFailureCount), remediationSucceeded=$($metricsNow.remediationSucceeded), avgRemediationMs=$($metricsNow.averageRemediationDurationMs)"
    Record-Step -TestId "TEST 7 - AUDIT TRAIL" -Passed ($remPersisted.data.Count -ge 1) -Evidence "persisted failures & remediations count=$($remPersisted.data.Count)"

    # TEST 8 - FAILURE HANDLING (Unrecoverable ImagePullBackOff)
    $badImageYaml = @"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: unrecoverable-image-app
  namespace: kubepulse-test
  labels:
    app: unrecoverable-image-app
spec:
  replicas: 1
  selector:
    matchLabels:
      app: unrecoverable-image-app
  template:
    metadata:
      labels:
        app: unrecoverable-image-app
    spec:
      containers:
        - name: bad
          image: kubepulse.local/nonexistent-image:9.9.9
          imagePullPolicy: IfNotPresent
"@
    $badImageYaml | kubectl apply -f - | Out-Null

    $imgFailure = $null
    $escalatedRem = $null
    $deadline8 = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline8) {
        Start-Sleep -Seconds 2
        $fResp8 = (Invoke-RestMethod -Uri "$TelemetryUrl/api/telemetry/failures?namespace=kubepulse-test&limit=50" -TimeoutSec 10).data
        $imgFailure = $fResp8 | Where-Object { $_.category -eq "IMAGE_PULL_BACKOFF" -and $_.resourceName -like "unrecoverable-image-app*" } | Select-Object -First 1
        $rResp8 = (Invoke-RestMethod -Uri "$RemediationUrl/api/remediation/executions?limit=50" -TimeoutSec 10).data
        $escalatedRem = $rResp8 | Where-Object { $_.namespace -eq "kubepulse-test" -and $_.status -eq "ESCALATED" -and $_.failureCategory -eq "IMAGE_PULL_BACKOFF" } | Select-Object -First 1
        if ($imgFailure -and $escalatedRem) {
            break
        }
    }
    Record-Step -TestId "TEST 8 - FAILURE HANDLING" -Passed ($null -ne $imgFailure -and $null -ne $escalatedRem) -Evidence $(if ($escalatedRem) { "status=$($escalatedRem.status), strategy=$($escalatedRem.strategy), summary=$($escalatedRem.verificationSummary)" } else { "Escalation record not observed" })
} catch {
    Record-Step -TestId "E2E Runner" -Passed $false -Evidence $_.Exception.Message
} finally {
    Write-Host "`nCleaning up disposable test deployments..." -ForegroundColor Yellow
    & kubectl delete deployment disposable-victim unrecoverable-image-app -n kubepulse-test --ignore-not-found=true | Out-Null
}

Write-Host "`n=== Phase 4 Live Minikube Test Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize
if ($allPassed) {
    Write-Host "RESULT: PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host "RESULT: FAIL" -ForegroundColor Red
    exit 1
}
