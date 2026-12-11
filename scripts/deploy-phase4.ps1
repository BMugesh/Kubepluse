[CmdletBinding()]
param(
    [switch]$SkipTests,
    [switch]$SkipDockerBuild,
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

try {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $k8sDir = Join-Path $repoRoot "k8s"
    $cachedMongod = Join-Path $env:USERPROFILE ".cache\mongodb-binaries\mongod-7.0.16.exe"
    if ([string]::IsNullOrWhiteSpace($env:MONGOMS_SYSTEM_BINARY) -and (Test-Path $cachedMongod)) {
        $env:MONGOMS_SYSTEM_BINARY = $cachedMongod
    }

    Write-Step "1. Checking required runtime & cluster prerequisites"
    Assert-CommandExists -Name "java" -InstallHint "Install Java 21 LTS."
    Assert-CommandExists -Name "node" -InstallHint "Install Node.js 22+ LTS."
    Assert-CommandExists -Name "npm" -InstallHint "Install npm (bundled with Node.js 22+)."
    Assert-CommandExists -Name "docker" -InstallHint "Install Docker Desktop."
    Assert-CommandExists -Name "kubectl" -InstallHint "Install kubectl."
    Assert-CommandExists -Name "minikube" -InstallHint "Install Minikube."

    Invoke-Native -Executable "docker" -Arguments @("info", "--format", "Docker {{.ServerVersion}}") -FailureMessage "Docker daemon is not reachable"
    Invoke-Native -Executable "minikube" -Arguments @("status") -FailureMessage "Minikube is not running. Start Minikube first via scripts/setup.ps1"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "--raw=/readyz") -FailureMessage "Kubernetes API server is not ready"

    Write-Step "2. Building & validating Phase 1-4 services"
    if (-not $SkipTests) {
        Push-Location (Join-Path $repoRoot "victim-service")
        try {
            Invoke-Native -Executable ".\mvnw.cmd" -Arguments @("clean", "package") -FailureMessage "victim-service build/tests failed"
        } finally { Pop-Location }

        Push-Location (Join-Path $repoRoot "chaos-engine")
        try {
            Invoke-Native -Executable ".\mvnw.cmd" -Arguments @("clean", "package") -FailureMessage "chaos-engine build/tests failed"
        } finally { Pop-Location }

        foreach ($nodeSvc in @("telemetry-hub", "remediation-engine", "dashboard")) {
            Push-Location (Join-Path $repoRoot $nodeSvc)
            try {
                if (-not (Test-Path "node_modules")) {
                    Invoke-Native -Executable "npm" -Arguments @("ci") -FailureMessage "npm ci failed for $nodeSvc"
                }
                Invoke-Native -Executable "npm" -Arguments @("run", "typecheck") -FailureMessage "TypeScript typecheck failed for $nodeSvc"
                Invoke-Native -Executable "npm" -Arguments @("run", "build") -FailureMessage "Build failed for $nodeSvc"
                Invoke-Native -Executable "npm" -Arguments @("test") -FailureMessage "Tests failed for $nodeSvc"
            } finally { Pop-Location }
        }
    } else {
        Write-Host "WARNING: Skipping builds/tests (-SkipTests)." -ForegroundColor Yellow
    }

    $images = @(
        @{ Tag = "victim-service:1.0.0"; Context = (Join-Path $repoRoot "victim-service") },
        @{ Tag = "chaos-engine:1.0.0"; Context = (Join-Path $repoRoot "chaos-engine") },
        @{ Tag = "telemetry-hub:1.0.0"; Context = (Join-Path $repoRoot "telemetry-hub") },
        @{ Tag = "remediation-engine:1.0.0"; Context = (Join-Path $repoRoot "remediation-engine") },
        @{ Tag = "kubepulse-dashboard:1.0.0"; Context = (Join-Path $repoRoot "dashboard") }
    )

    if (-not $SkipDockerBuild) {
        Write-Step "3. Building container images and loading into Minikube"
        foreach ($img in $images) {
            Write-Host "Building $($img.Tag)..." -ForegroundColor Gray
            Invoke-Native -Executable "docker" -Arguments @("build", "-t", $img.Tag, $img.Context) -FailureMessage "Docker build failed for $($img.Tag)"
            Invoke-Native -Executable "minikube" -Arguments @("image", "load", $img.Tag) -FailureMessage "Minikube image load failed for $($img.Tag)"
        }
    } else {
        Write-Step "3. Skipping Docker build (-SkipDockerBuild); loading existing cached images if present"
        foreach ($img in $images) {
            & docker image inspect $img.Tag *> $null
            if ($LASTEXITCODE -ne 0) {
                throw "Docker image '$($img.Tag)' not found locally while -SkipDockerBuild is set."
            }
            Invoke-Native -Executable "minikube" -Arguments @("image", "load", $img.Tag) -FailureMessage "Minikube image load failed for $($img.Tag)"
        }
    }

    Write-Step "4. Applying Kubernetes Kustomize manifests & isolated test namespace RBAC"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-k", $k8sDir) -FailureMessage "Failed to apply kustomize manifests"
    Invoke-Native -Executable "kubectl" -Arguments @("apply", "-f", (Join-Path $k8sDir "test-namespace.yaml")) -FailureMessage "Failed to apply isolated test namespace RBAC"

    Write-Step "5. Waiting for StatefulSet and Deployment rollouts"
    Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "statefulset/mongodb", "-n", "kubepulse", "--timeout=180s") -FailureMessage "MongoDB rollout failed"
    foreach ($dep in @("victim-service", "chaos-engine", "telemetry-hub", "remediation-engine", "kubepulse-dashboard")) {
        Invoke-Native -Executable "kubectl" -Arguments @("rollout", "status", "deployment/$dep", "-n", "kubepulse", "--timeout=180s") -FailureMessage "Deployment '$dep' rollout failed or timed out"
    }

    if (-not $SkipHealthCheck) {
        Write-Step "6. Running post-deploy verification"
        & (Join-Path $PSScriptRoot "verify-phase4.ps1")
        if ($LASTEXITCODE -ne 0) {
            throw "verify-phase4.ps1 failed after deployment."
        }
    }

    Write-Host "`nKubePulse Phase 4 full cluster deployment completed successfully." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Phase 4 deployment failed: $_"
    exit 1
}
