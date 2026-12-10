[CmdletBinding()]
param(
    [switch]$SkipTests,
    [switch]$SkipDockerBuild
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
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if (-not $cmd) {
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
    $engineDir = Join-Path $repoRoot "chaos-engine"
    $k8sDir = Join-Path $repoRoot "k8s"
    $imageTag = "chaos-engine:1.0.0"

    if (-not (Test-Path $engineDir)) {
        throw "Chaos Engine directory not found: $engineDir"
    }

    Write-Step "Checking Docker, kubectl, and Minikube prerequisites"
    Assert-CommandExists -Name "docker" -InstallHint "Install Docker Desktop and run scripts/setup.ps1."
    Assert-CommandExists -Name "kubectl" -InstallHint "Install kubectl and run scripts/setup.ps1."
    Assert-CommandExists -Name "minikube" -InstallHint "Install Minikube and run scripts/setup.ps1."
    Invoke-Native -Executable "docker" -Arguments @("info", "--format", "{{.ServerVersion}}") -FailureMessage "Docker daemon is not reachable. Run scripts/setup.ps1 first"
    Invoke-Native -Executable "minikube" -Arguments @("status") -FailureMessage "Minikube is not running. Run scripts/setup.ps1 first"

    Write-Step "Building chaos-engine with Maven"
    $mvnwPath = Join-Path $engineDir "mvnw.cmd"
    $mvnExe = if (Test-Path $mvnwPath) { $mvnwPath } else { "mvn" }
    $mvnArgs = if ($SkipTests) { @("-B", "clean", "package", "-DskipTests") } else { @("-B", "clean", "test", "package") }

    Push-Location $engineDir
    try {
        Invoke-Native -Executable $mvnExe -Arguments $mvnArgs -FailureMessage "Maven build failed for chaos-engine"
    } finally {
        Pop-Location
    }

    if (-not $SkipDockerBuild) {
        Write-Step "Building Docker image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("build", "-t", $imageTag, $engineDir) -FailureMessage "Docker image build failed for chaos-engine"
    } else {
        Write-Step "Skipping Docker build (-SkipDockerBuild); checking local image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("image", "inspect", $imageTag) -FailureMessage "Local Docker image '$imageTag' was not found"
    }

    Write-Step "Loading image '$imageTag' into Minikube"
    Invoke-Native -Executable "minikube" -Arguments @("image", "load", $imageTag) -FailureMessage "Failed to load '$imageTag' into Minikube"

    Write-Step "Applying namespace and RBAC manifests"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "namespace.yaml"), "-f", (Join-Path $k8sDir "chaos-engine-rbac.yaml")) -FailureMessage "Failed to apply chaos-engine RBAC manifests"

    Write-Step "Deploying chaos-engine Deployment and Service"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "chaos-engine-deployment.yaml"), "-f", (Join-Path $k8sDir "chaos-engine-service.yaml")) -FailureMessage "Failed to apply chaos-engine Deployment/Service"

    Write-Step "Waiting for chaos-engine rollout completion"
    Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "deployment/chaos-engine", "-n", "kubepulse", "--timeout=180s") -FailureMessage "chaos-engine rollout timed out or failed"

    Write-Step "Verifying ServiceAccount assignment"
    $configuredSa = (& kubectl get deployment chaos-engine -n kubepulse -o jsonpath='{.spec.template.spec.serviceAccountName}')
    if ($LASTEXITCODE -ne 0 -or $configuredSa -ne "chaos-engine") {
        throw "Expected Deployment serviceAccountName 'chaos-engine', got '$configuredSa'"
    }
    Write-Host "Deployment ServiceAccount verified: $configuredSa"

    Write-Step "Current chaos-engine Kubernetes resources in namespace 'kubepulse'"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "serviceaccount,role,rolebinding,deployment,pods,svc", "-n", "kubepulse", "-l", "app=chaos-engine", "-o", "wide") -FailureMessage "Failed to display chaos-engine resources"

    Write-Host "`nChaos Engine deployment completed successfully." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Deploy chaos-engine failed: $_"
    exit 1
}
