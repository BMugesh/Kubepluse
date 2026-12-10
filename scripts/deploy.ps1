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
    $serviceDir = Join-Path $repoRoot "victim-service"
    $k8sDir = Join-Path $repoRoot "k8s"
    $imageTag = "victim-service:1.0.0"

    if (-not (Test-Path $serviceDir)) {
        throw "Service directory not found: $serviceDir"
    }
    if (-not (Test-Path $k8sDir)) {
        throw "Kubernetes manifest directory not found: $k8sDir"
    }

    Write-Step "Checking Docker, kubectl, and Minikube prerequisites"
    Assert-CommandExists -Name "docker" -InstallHint "Install Docker Desktop and run scripts/setup.ps1."
    Assert-CommandExists -Name "kubectl" -InstallHint "Install kubectl and run scripts/setup.ps1."
    Assert-CommandExists -Name "minikube" -InstallHint "Install Minikube (e.g. 'winget install Kubernetes.minikube') and run scripts/setup.ps1."
    Invoke-Native -Executable "docker" -Arguments @("info", "--format", "{{.ServerVersion}}") -FailureMessage "Docker daemon is not reachable. Run scripts/setup.ps1 first"
    Invoke-Native -Executable "minikube" -Arguments @("status") -FailureMessage "Minikube is not running. Run scripts/setup.ps1 first"

    Write-Step "Building victim-service with Maven"
    $mvnwPath = Join-Path $serviceDir "mvnw.cmd"
    $mvnExe = if (Test-Path $mvnwPath) { $mvnwPath } else { "mvn" }
    $mvnArgs = if ($SkipTests) { @("-B", "clean", "package", "-DskipTests") } else { @("-B", "clean", "test", "package") }

    Push-Location $serviceDir
    try {
        Invoke-Native -Executable $mvnExe -Arguments $mvnArgs -FailureMessage "Maven build failed"
    } finally {
        Pop-Location
    }

    if (-not $SkipDockerBuild) {
        Write-Step "Building Docker image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("build", "-t", $imageTag, $serviceDir) -FailureMessage "Docker image build failed"
    } else {
        Write-Step "Skipping Docker build (-SkipDockerBuild); checking local image '$imageTag'"
        Invoke-Native -Executable "docker" -Arguments @("image", "inspect", $imageTag) -FailureMessage "Local Docker image '$imageTag' was not found"
    }

    Write-Step "Loading image '$imageTag' into Minikube"
    Invoke-Native -Executable "minikube" -Arguments @("image", "load", $imageTag) -FailureMessage "Failed to load Docker image into Minikube"

    Write-Step "Applying Kubernetes manifests with Kustomize"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-k", $k8sDir) -FailureMessage "kubectl apply failed"

    Write-Step "Waiting for Deployment rollout completion"
    Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "deployment/victim-service", "-n", "kubepulse", "--timeout=180s") -FailureMessage "Deployment rollout timed out or failed"

    Write-Step "Current Kubernetes resource status in namespace 'kubepulse'"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "deployment,rs,pods,svc", "-n", "kubepulse", "-o", "wide") -FailureMessage "Failed to retrieve Kubernetes resources"

    Write-Host "`nDeployment completed successfully." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Deploy failed: $_"
    exit 1
}
