<#
.SYNOPSIS
    Starts RepoLens AI (Ollama), Backend (FastAPI/uvicorn), and Frontend (Vite) in parallel with timestamped logs.
.EXAMPLE
    .\start-dev.ps1
    .\start-dev.ps1 -UseNodemon
#>
param(
    [switch]$UseNodemon,
    [int]$ContextLength = 16384
)

$ErrorActionPreference = "Stop"
$RepoRoot = $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"

$LogQueue = [System.Collections.Concurrent.ConcurrentQueue[psobject]]::new()
$StartedProcesses = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$EventSubscriptions = [System.Collections.Generic.List[object]]::new()

function Add-LogEntry {
    param(
        [string]$Service,
        [string]$Message,
        [string]$Color = "Gray"
    )
    if ([string]::IsNullOrWhiteSpace($Message)) { return }
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss.fff")
    $LogQueue.Enqueue([pscustomobject]@{
        Line  = "[$ts] [$($Service.PadRight(8))] $Message"
        Color = $Color
    })
}

function Start-TrackedProcess {
    param(
        [string]$Service,
        [string]$FileName,
        [string]$Arguments,
        [string]$WorkingDirectory,
        [string]$Color,
        [hashtable]$EnvOverrides = @{}
    )

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $FileName
    $psi.Arguments = $Arguments
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true

    foreach ($entry in $EnvOverrides.GetEnumerator()) {
        $psi.EnvironmentVariables[$entry.Key] = [string]$entry.Value
    }

    $proc = [System.Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    $proc.EnableRaisingEvents = $true

    $msgData = @{
        Queue   = $LogQueue
        Service = $Service
        Color   = $Color
    }

    $outSub = Register-ObjectEvent -InputObject $proc -EventName "OutputDataReceived" -MessageData $msgData -Action {
        $text = $EventArgs.Data
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss.fff")
            $svc = $Event.MessageData.Service.PadRight(8)
            $Event.MessageData.Queue.Enqueue([pscustomobject]@{
                Line  = "[$ts] [$svc] $text"
                Color = $Event.MessageData.Color
            })
        }
    }

    $errSub = Register-ObjectEvent -InputObject $proc -EventName "ErrorDataReceived" -MessageData $msgData -Action {
        $text = $EventArgs.Data
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss.fff")
            $svc = $Event.MessageData.Service.PadRight(8)
            $Event.MessageData.Queue.Enqueue([pscustomobject]@{
                Line  = "[$ts] [$svc] $text"
                Color = $Event.MessageData.Color
            })
        }
    }

    $EventSubscriptions.Add($outSub)
    $EventSubscriptions.Add($errSub)

    [void]$proc.Start()
    $proc.BeginOutputReadLine()
    $proc.BeginErrorReadLine()
    $StartedProcesses.Add($proc)

    Add-LogEntry -Service $Service -Message "Started PID $($proc.Id)" -Color $Color
    return $proc
}

try {
    Add-LogEntry -Service "launcher" -Message "Starting RepoLens stack (AI + Backend + Frontend)..." -Color "White"

    # 1. AI (Ollama on :11434)
    $ollamaListening = Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue
    if ($ollamaListening) {
        Add-LogEntry -Service "ai" -Message "Ollama already listening on :11434" -Color "Magenta"
    } else {
        $ollamaExe = (Get-Command ollama -ErrorAction SilentlyContinue).Source
        if (-not $ollamaExe) {
            $ollamaCandidates = @(
                (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"),
                (Join-Path $env:ProgramFiles "Ollama\ollama.exe")
            )
            $ollamaExe = $ollamaCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
        }
        if (-not $ollamaExe) {
            Add-LogEntry -Service "ai" -Message "ollama executable not found; install Ollama or start it from Start Menu." -Color "Red"
        } else {
            Start-TrackedProcess `
                -Service "ai" `
                -FileName $ollamaExe `
                -Arguments "serve" `
                -WorkingDirectory $RepoRoot `
                -Color "Magenta" `
                -EnvOverrides @{ OLLAMA_CONTEXT_LENGTH = $ContextLength } | Out-Null
        }
    }

    # 2. Backend (FastAPI on :8000)
    $backendListening = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
    if ($backendListening) {
        Add-LogEntry -Service "backend" -Message "Port 8000 is already in use; stop existing process or use that server." -Color "Yellow"
    } elseif ($UseNodemon) {
        Start-TrackedProcess `
            -Service "backend" `
            -FileName "cmd.exe" `
            -Arguments '/c npx --yes nodemon --watch app --watch .env --ext py,env --exec ".venv\Scripts\uvicorn.exe app.main:app --port 8000"' `
            -WorkingDirectory $BackendDir `
            -Color "Cyan" | Out-Null
    } else {
        $uvicornExe = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"
        Start-TrackedProcess `
            -Service "backend" `
            -FileName $uvicornExe `
            -Arguments "app.main:app --reload --port 8000" `
            -WorkingDirectory $BackendDir `
            -Color "Cyan" | Out-Null
    }

    # 3. Frontend (Vite on :5173)
    $corepackHome = Join-Path $RepoRoot ".corepack"
    $frontendListening = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
    if ($frontendListening) {
        Add-LogEntry -Service "frontend" -Message "Port 5173 is already in use." -Color "Yellow"
    } else {
        Start-TrackedProcess `
            -Service "frontend" `
            -FileName "cmd.exe" `
            -Arguments "/c corepack pnpm dev" `
            -WorkingDirectory $FrontendDir `
            -Color "Green" `
            -EnvOverrides @{ COREPACK_HOME = $corepackHome } | Out-Null
    }

    Add-LogEntry -Service "launcher" -Message "Press Ctrl+C to stop all started services." -Color "White"

    while ($true) {
        $item = $null
        while ($LogQueue.TryDequeue([ref]$item)) {
            Write-Host $item.Line -ForegroundColor $item.Color
        }
        Start-Sleep -Milliseconds 100
    }
}
finally {
    Write-Host ""
    Write-Host "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff')] [launcher] Shutting down started services..." -ForegroundColor Yellow

    foreach ($sub in $EventSubscriptions) {
        try { Unregister-Event -SubscriptionId $sub.Id -ErrorAction SilentlyContinue } catch {}
        try { Remove-Job -Id $sub.Id -Force -ErrorAction SilentlyContinue } catch {}
    }

    foreach ($proc in $StartedProcesses) {
        try {
            if (-not $proc.HasExited) {
                & taskkill /PID $proc.Id /T /F 2>$null | Out-Null
            }
        } catch {}
    }
}
