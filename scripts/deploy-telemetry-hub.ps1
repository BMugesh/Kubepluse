[CmdletBinding()]
param(
    [switch]$SkipTests,
    [switch]$SkipDockerBuild,
    [switch]$SkipMongoDeployment,
    [switch]$SkipHealthCheck
)

$ErrorActionPreference = 'Stop'

function Write-Step {
    param([string]$Message)
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Assert-CommandExists {
    param(
        [string]$Name,
        [string]$InstallHint
    )
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Required tool '$Name' was not found on PATH. $InstallHint"
    }
}

function Invoke-Native {
    param(
        [string]$Executable,
        [string[]]$Arguments,
        [string]$FailureMessage
    )
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$FailureMessage (exit code $LASTEXITCODE)"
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
            # Ignore retry failures while port-forward establishes
        } finally {
            $client.Dispose()
        }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

$portForwardProcess = $null

try {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $hubDir = Join-Path $repoRoot "telemetry-hub"
    $k8sDir = Join-Path $repoRoot "k8s"
    $imageTag = "telemetry-hub:1.0.0"
    $cachedMongod = Join-Path $env:USERPROFILE ".cache\mongodb-binaries\mongod-7.0.16.exe"

    if (-not (Test-Path $hubDir)) {
        throw "Telemetry Hub directory not found: $hubDir"
    }

    Write-Step "1. Checking required prerequisites (Docker, kubectl, Minikube, Node.js, npm)"
    Assert-CommandExists -Name "docker" -InstallHint "Install Docker Desktop and run scripts/setup.ps1."
    Assert-CommandExists -Name "kubectl" -InstallHint "Install kubectl and run scripts/setup.ps1."
    Assert-CommandExists -Name "minikube" -InstallHint "Install Minikube and run scripts/setup.ps1."
    Assert-CommandExists -Name "node" -InstallHint "Install Node.js LTS 22+."
    Assert-CommandExists -Name "npm" -InstallHint "Install npm (bundled with Node.js 22+)."

    $nodeVersionRaw = (& node -v).Trim()
    if ($LASTEXITCODE -ne 0 -or -not ($nodeVersionRaw -match '^v(\d+)')) {
        throw "Unable to determine Node.js version: '$nodeVersionRaw'"
    }
    $nodeMajor = [int]$Matches[1]
    if ($nodeMajor -lt 22) {
        throw "Node.js >= 22 is required for telemetry-hub, found $nodeVersionRaw"
    }
    Write-Host "Node.js detected: $nodeVersionRaw" -ForegroundColor Gray

    Write-Step "2. Validating Docker daemon, kubectl context, and Minikube cluster status"
    Invoke-Native -Executable "docker" -Arguments @("info", "--format", "Docker Server {{.ServerVersion}}") -FailureMessage "Docker daemon is not reachable. Start Docker Desktop first"

    $kubeContext = (& kubectl config current-context 2>&1) | Out-String
    if ($LASTEXITCODE -ne 0) {
        throw "kubectl current-context check failed: $kubeContext"
    }
    Write-Host "kubectl current-context: $($kubeContext.Trim())" -ForegroundColor Gray

    Invoke-Native -Executable "minikube" -Arguments @("status") -FailureMessage "Minikube is not running. Start Minikube via scripts/setup.ps1 before deploying"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "--raw=/readyz") -FailureMessage "Kubernetes API server is not ready"

    Write-Step "3. Building telemetry-hub and running automated tests"
    if ([string]::IsNullOrWhiteSpace($env:MONGOMS_SYSTEM_BINARY) -and (Test-Path $cachedMongod)) {
        $env:MONGOMS_SYSTEM_BINARY = $cachedMongod
        Write-Host "Using cached MongoDB binary for tests: $cachedMongod" -ForegroundColor Gray
    }

    Push-Location $hubDir
    try {
        if (-not (Test-Path (Join-Path $hubDir "node_modules"))) {
            Write-Host "Installing telemetry-hub npm dependencies..." -ForegroundColor Gray
            Invoke-Native -Executable "npm" -Arguments @("ci") -FailureMessage "npm ci failed for telemetry-hub"
        }
        Invoke-Native -Executable "npm" -Arguments @("run", "typecheck") -FailureMessage "TypeScript typecheck failed"
        Invoke-Native -Executable "npm" -Arguments @("run", "build") -FailureMessage "TypeScript build failed"
        if (-not $SkipTests) {
            Invoke-Native -Executable "npm" -Arguments @("test") -FailureMessage "Automated tests failed"
        } else {
            Write-Host "WARNING: Skipping unit tests because -SkipTests was specified." -ForegroundColor Yellow
        }
    } finally {
        Pop-Location
    }

    if (-not $SkipDockerBuild) {
        Write-Step "4. Building container image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("build", "-t", $imageTag, $hubDir) -FailureMessage "Docker build failed for telemetry-hub (if behind an intercepting TLS proxy, check Docker Desktop certificates or pass -SkipDockerBuild if image is already cached)"
    } else {
        Write-Step "4. Skipping Docker build (-SkipDockerBuild); checking cached image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("image", "inspect", $imageTag) -FailureMessage "Local image '$imageTag' not found"
    }

    Write-Step "5. Loading image '$imageTag' into Minikube"
    Invoke-Native -Executable "minikube" -Arguments @("image", "load", $imageTag) -FailureMessage "Failed to load '$imageTag' into Minikube"

    Write-Step "6. Applying namespace and least-privilege RBAC manifests"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "namespace.yaml"), "-f", (Join-Path $k8sDir "telemetry-hub-rbac.yaml")) -FailureMessage "Failed to apply telemetry-hub RBAC"

    if (-not $SkipMongoDeployment) {
        Write-Step "7. Deploying MongoDB StatefulSet and Service"
        Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "mongodb-statefulset.yaml")) -FailureMessage "Failed to apply MongoDB StatefulSet"
        Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "statefulset/mongodb", "-n", "kubepulse", "--timeout=180s") -FailureMessage "MongoDB StatefulSet rollout failed or timed out"
    }

    Write-Step "8. Deploying telemetry-hub Deployment and Service"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "telemetry-hub-deployment.yaml"), "-f", (Join-Path $k8sDir "telemetry-hub-service.yaml")) -FailureMessage "Failed to apply telemetry-hub Deployment/Service"

    Write-Step "9. Waiting for telemetry-hub rollout completion"
    Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "deployment/telemetry-hub", "-n", "kubepulse", "--timeout=180s") -FailureMessage "telemetry-hub rollout timed out or failed"

    $depJson = (& kubectl get deployment telemetry-hub -n kubepulse -o json) | ConvertFrom-Json
    $readyReplicas = if ($null -ne $depJson.status.readyReplicas) { [int]$depJson.status.readyReplicas } else { 0 }
    if ($readyReplicas -lt 1) {
        throw "telemetry-hub Deployment reports readyReplicas=$readyReplicas after rollout."
    }

    if (-not $SkipHealthCheck) {
        Write-Step "10. Verifying live service health endpoint via temporary port-forward"
        $pfPort = 18182
        $portForwardProcess = Start-Process -FilePath "kubectl" -ArgumentList @("port-forward", "-n", "kubepulse", "svc/telemetry-hub", "$($pfPort):8082") -PassThru -WindowStyle Hidden
        if (-not (Wait-LocalPortOpen -Port $pfPort -TimeoutSeconds 20)) {
            throw "Timed out waiting for temporary port-forward to svc/telemetry-hub:$pfPort"
        }

        $healthResponse = Invoke-RestMethod -Uri "http://127.0.0.1:$pfPort/api/telemetry/health" -Method Get -TimeoutSec 10
        $healthData = $healthResponse.data
        if ($healthData.status -ne "UP" -and $healthData.status -ne "DEGRADED") {
            throw "Unexpected telemetry-hub health status: $($healthResponse | ConvertTo-Json -Compress)"
        }
        if (-not $healthData.kubernetesConnected) {
            throw "telemetry-hub reports kubernetesConnected=false after deployment."
        }
        Write-Host ("Service health check passed: status={0}, k8sConnected={1}, mongoConnected={2}" -f $healthData.status, $healthData.kubernetesConnected, $healthData.mongoConnected) -ForegroundColor Green
    }

    Write-Step "11. Current telemetry-hub & MongoDB resources in namespace 'kubepulse'"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "serviceaccount,role,rolebinding,statefulset,pvc,deployment,pods,svc", "-n", "kubepulse", "-o", "wide") -FailureMessage "Failed to retrieve Kubernetes resources"

    Write-Host "`nTelemetry Hub deployment completed and verified successfully." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Deploy telemetry-hub failed: $_"
    exit 1
} finally {
    if ($null -ne $portForwardProcess -and -not $portForwardProcess.HasExited) {
        Stop-Process -Id $portForwardProcess.Id -Force -ErrorAction SilentlyContinue
    }
}
