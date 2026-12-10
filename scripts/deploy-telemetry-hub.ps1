[CmdletBinding()]
param(
    [switch]$SkipTests,
    [switch]$SkipDockerBuild,
    [switch]$SkipMongoDeployment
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

try {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $hubDir = Join-Path $repoRoot "telemetry-hub"
    $k8sDir = Join-Path $repoRoot "k8s"
    $imageTag = "telemetry-hub:1.0.0"

    if (-not (Test-Path $hubDir)) {
        throw "Telemetry Hub directory not found: $hubDir"
    }

    Write-Step "Checking Docker, kubectl, Minikube, and Node.js prerequisites"
    Assert-CommandExists -Name "docker" -InstallHint "Install Docker Desktop and run scripts/setup.ps1."
    Assert-CommandExists -Name "kubectl" -InstallHint "Install kubectl and run scripts/setup.ps1."
    Assert-CommandExists -Name "minikube" -InstallHint "Install Minikube and run scripts/setup.ps1."
    Invoke-Native -Executable "docker" -Arguments @("info", "--format", "{{.ServerVersion}}") -FailureMessage "Docker daemon is not reachable"
    Invoke-Native -Executable "minikube" -Arguments @("status") -FailureMessage "Minikube is not running. Run scripts/setup.ps1 first"

    if (-not $SkipTests) {
        Write-Step "Running telemetry-hub TypeScript build and automated tests"
        Assert-CommandExists -Name "npm" -InstallHint "Install Node.js LTS (22+)."
        Push-Location $hubDir
        try {
            Invoke-Native -Executable "npm" -Arguments @("run", "typecheck") -FailureMessage "TypeScript typecheck failed"
            Invoke-Native -Executable "npm" -Arguments @("test") -FailureMessage "Automated tests failed"
        } finally {
            Pop-Location
        }
    }

    if (-not $SkipDockerBuild) {
        Write-Step "Building Docker image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("build", "-t", $imageTag, $hubDir) -FailureMessage "Docker build failed for telemetry-hub"
    } else {
        Write-Step "Skipping Docker build (-SkipDockerBuild); inspecting local '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("image", "inspect", $imageTag) -FailureMessage "Local image '$imageTag' not found"
    }

    Write-Step "Loading image '$imageTag' into Minikube"
    Invoke-Native -Executable "minikube" -Arguments @("image", "load", $imageTag) -FailureMessage "Failed to load '$imageTag' into Minikube"

    Write-Step "Applying namespace and read-only RBAC manifests"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "namespace.yaml"), "-f", (Join-Path $k8sDir "telemetry-hub-rbac.yaml")) -FailureMessage "Failed to apply telemetry-hub RBAC"

    if (-not $SkipMongoDeployment) {
        Write-Step "Deploying MongoDB StatefulSet and Service"
        Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "mongodb-statefulset.yaml")) -FailureMessage "Failed to apply MongoDB StatefulSet"
        Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "statefulset/mongodb", "-n", "kubepulse", "--timeout=180s") -FailureMessage "MongoDB StatefulSet rollout failed or timed out"
    }

    Write-Step "Deploying telemetry-hub Deployment and Service"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "telemetry-hub-deployment.yaml"), "-f", (Join-Path $k8sDir "telemetry-hub-service.yaml")) -FailureMessage "Failed to apply telemetry-hub Deployment/Service"

    Write-Step "Waiting for telemetry-hub rollout completion"
    Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "deployment/telemetry-hub", "-n", "kubepulse", "--timeout=180s") -FailureMessage "telemetry-hub rollout timed out or failed"

    Write-Step "Current telemetry-hub & MongoDB resources in namespace 'kubepulse'"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "serviceaccount,role,rolebinding,statefulset,pvc,deployment,pods,svc", "-n", "kubepulse", "-o", "wide") -FailureMessage "Failed to retrieve Kubernetes resources"

    Write-Host "`nTelemetry Hub deployment completed successfully." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Deploy telemetry-hub failed: $_"
    exit 1
}
