[CmdletBinding()]
param(
    [switch]$StartDocker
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
    return $cmd.Source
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

function Test-DockerDaemon {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & docker info --format '{{.ServerVersion}}' *> $null
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prev
    }
}

try {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $mvnwPath = Join-Path $repoRoot "victim-service\mvnw.cmd"

    Write-Step "Checking Java installation"
    $javaPath = Assert-CommandExists -Name "java" -InstallHint "Install Java 21 LTS (Eclipse Temurin) and add it to PATH."
    Write-Host "Found java at: $javaPath"
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $javaVersionLines = & java -version 2>&1
    $javaExit = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    if ($javaExit -ne 0) {
        throw "Failed to execute 'java -version'."
    }
    $javaVersionLines | ForEach-Object { Write-Host "  $_" }
    $firstLine = ($javaVersionLines | Select-Object -First 1).ToString()
    if ($firstLine -match '"(\d+)') {
        $majorVersion = [int]$Matches[1]
        if ($majorVersion -ne 21) {
            Write-Warning "Detected Java $majorVersion. Phase 1 targets Java 21 LTS (pom.xml compiles with --release 21, and Docker uses Temurin 21)."
        }
    }

    Write-Step "Checking Maven availability"
    $mvnCmd = Get-Command mvn -ErrorAction SilentlyContinue
    if ($mvnCmd) {
        Write-Host "Found system Maven at: $($mvnCmd.Source)"
    } elseif (Test-Path $mvnwPath) {
        Write-Host "System 'mvn' not found; using Maven Wrapper at: $mvnwPath"
    } else {
        throw "Neither 'mvn' nor '$mvnwPath' is available."
    }

    Write-Step "Checking Docker CLI and Docker Desktop daemon"
    $dockerPath = Assert-CommandExists -Name "docker" -InstallHint "Install Docker Desktop for Windows."
    Write-Host "Found docker at: $dockerPath"

    if (-not (Test-DockerDaemon)) {
        $dockerDesktopExe = Join-Path $env:LocalAppData "Programs\DockerDesktop\Docker Desktop.exe"
        if (-not (Test-Path $dockerDesktopExe)) {
            $dockerDesktopExe = "C:\Program Files\Docker\Docker\Docker Desktop.exe"
        }

        if ($StartDocker -and (Test-Path $dockerDesktopExe)) {
            Write-Host "Docker daemon is not running. Launching Docker Desktop..."
            Start-Process -FilePath $dockerDesktopExe | Out-Null
            $deadline = (Get-Date).AddSeconds(120)
            while (-not (Test-DockerDaemon)) {
                if ((Get-Date) -gt $deadline) {
                    throw "Timed out waiting for Docker Desktop daemon to become ready."
                }
                Start-Sleep -Seconds 3
            }
        } else {
            throw "Docker daemon is not running. Start Docker Desktop (or re-run setup.ps1 -StartDocker) and wait until Engine is running."
        }
    }
    $dockerServerVersion = & docker info --format '{{.ServerVersion}}'
    Write-Host "Docker daemon is running (Server version: $dockerServerVersion)"

    Write-Step "Checking kubectl availability"
    $kubectlPath = Assert-CommandExists -Name "kubectl" -InstallHint "Enable kubectl via Docker Desktop or install Kubernetes CLI."
    Write-Host "Found kubectl at: $kubectlPath"
    Invoke-Native -Executable "kubectl" -Arguments @("version", "--client") -FailureMessage "kubectl client check failed"

    Write-Step "Checking Minikube availability"
    $minikubePath = Assert-CommandExists -Name "minikube" -InstallHint "Install Minikube (e.g. 'winget install Kubernetes.minikube') and restart your terminal."
    Write-Host "Found minikube at: $minikubePath"
    Invoke-Native -Executable "minikube" -Arguments @("version") -FailureMessage "minikube version check failed"

    Write-Step "Ensuring Minikube cluster is running with Docker driver"
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & minikube status *> $null
    $minikubeRunning = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prevPref

    if (-not $minikubeRunning) {
        Write-Host "Starting Minikube (driver=docker, cpus=2, memory=3072MB)..."
        Invoke-Native -Executable "minikube" -Arguments @("start", "--driver=docker", "--cpus=2", "--memory=3072") -FailureMessage "Failed to start Minikube cluster"
    } else {
        Write-Host "Minikube cluster is already running."
    }

    Write-Step "Verifying Kubernetes node readiness"
    Invoke-Native -Executable "kubectl" -Arguments @("wait", "--for=condition=Ready", "node", "--all", "--timeout=120s") -FailureMessage "Kubernetes node did not reach Ready state"
    Invoke-Native -Executable "kubectl" -Arguments @("get", "nodes", "-o", "wide") -FailureMessage "Failed to list Kubernetes nodes"

    Write-Host "`nSetup complete. Local Kubernetes environment is ready." -ForegroundColor Green
    exit 0
} catch {
    Write-Error "Setup failed: $_"
    exit 1
}
