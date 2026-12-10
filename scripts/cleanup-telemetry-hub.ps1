[CmdletBinding()]
param(
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

function Write-Step {
    param([string]$Message)
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

try {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $k8sDir = Join-Path $repoRoot "k8s"

    if (-not $Force) {
        $confirmation = Read-Host "This will remove Phase 3 Telemetry Hub Kubernetes resources (service, deployment, RBAC) while preserving victim-service, chaos-engine, namespace kubepulse, and MongoDB data. Continue? (yes/no)"
        if ($confirmation -ne "yes") {
            Write-Host "Cleanup cancelled by user." -ForegroundColor Yellow
            exit 0
        }
    }

    Write-Step "Removing Phase 3 Telemetry Hub Kubernetes resources only"
    $manifests = @(
        (Join-Path $k8sDir "telemetry-hub-service.yaml"),
        (Join-Path $k8sDir "telemetry-hub-deployment.yaml"),
        (Join-Path $k8sDir "telemetry-hub-rbac.yaml")
    )

    foreach ($manifest in $manifests) {
        if (Test-Path $manifest) {
            & kubectl delete -f $manifest --ignore-not-found=true
            if ($LASTEXITCODE -ne 0) {
                throw "Failed deleting manifest $manifest"
            }
        }
    }

    Write-Step "Verifying preserved Phase 1, Phase 2, and MongoDB resources remain intact"
    & kubectl get deployments,statefulsets,pvc,pods,svc -n kubepulse

    Write-Host "`nPhase 3 Telemetry Hub cleanup completed safely." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Cleanup failed: $_"
    exit 1
}
