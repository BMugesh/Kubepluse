[CmdletBinding()]
param(
    [switch]$DeleteCluster
)

$ErrorActionPreference = 'Stop'

function Write-Step {
    param([string]$Message)
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

try {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $k8sDir = Join-Path $repoRoot "k8s"

    Write-Step "Removing KubePulse Kubernetes resources"
    & kubectl delete -k $k8sDir --ignore-not-found=true
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to delete Kubernetes resources (exit code $LASTEXITCODE)"
    }

    Write-Step "Confirming namespace 'kubepulse' cleanup"
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & kubectl wait --for=delete namespace/kubepulse --timeout=60s *> $null
    $ErrorActionPreference = $prevPref

    $remaining = & kubectl get namespace kubepulse --ignore-not-found 2>$null
    if ([string]::IsNullOrWhiteSpace($remaining)) {
        Write-Host "Namespace 'kubepulse' and all Phase 1 resources have been removed." -ForegroundColor Green
    } else {
        Write-Warning "Namespace 'kubepulse' is still terminating."
    }

    if ($DeleteCluster) {
        Write-Step "Deleting Minikube cluster (-DeleteCluster specified)"
        & minikube delete
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to delete Minikube cluster (exit code $LASTEXITCODE)"
        }
        Write-Host "Minikube cluster deleted." -ForegroundColor Green
    } else {
        Write-Host "Minikube cluster preserved. Pass -DeleteCluster if you also want to delete the Minikube VM/container."
    }

    exit 0
} catch {
    Write-Error "Cleanup failed: $_"
    exit 1
}
