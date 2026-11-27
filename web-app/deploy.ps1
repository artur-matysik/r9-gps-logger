# Deploy script for R9 GPS Logger (web app + backend) to the Homelab Docker host.
# Deployment target is read from web-app/.env (DEPLOY_HOST, DEPLOY_REMOTE_DIR, DEPLOY_PUBLIC_URL).
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    # --- Load deployment config from .env (gitignored) ---
    $envFile = Join-Path $PSScriptRoot '.env'
    if (-not (Test-Path $envFile)) { throw ".env not found. Copy .env.example to .env and fill in DEPLOY_* values." }
    $cfg = @{}
    Get-Content $envFile | Where-Object { $_ -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$' } | ForEach-Object {
        $cfg[$Matches[1]] = $Matches[2].Trim('"').Trim("'")
    }
    $DeployHost = $cfg['DEPLOY_HOST']
    $RemoteDir  = if ($cfg['DEPLOY_REMOTE_DIR']) { $cfg['DEPLOY_REMOTE_DIR'] } else { '~/r9-gps-logger' }
    $PublicUrl  = $cfg['DEPLOY_PUBLIC_URL']
    if (-not $DeployHost) { throw "DEPLOY_HOST is not set in .env (e.g. user@host)." }

    # --- 1. Determine base path and build frontend ---
    if ($cfg['VITE_BASE_PATH']) {
        $env:VITE_BASE_PATH = $cfg['VITE_BASE_PATH']
    } elseif ($PublicUrl) {
        try {
            $uri = [System.Uri]$PublicUrl
            if ($uri.AbsolutePath -and $uri.AbsolutePath -ne '/') {
                $base = $uri.AbsolutePath
                if (-not $base.EndsWith('/')) { $base += '/' }
                $env:VITE_BASE_PATH = $base
            }
        } catch {}
    }
    if ($env:VITE_BASE_PATH) {
        Write-Host "Configured base path: $env:VITE_BASE_PATH" -ForegroundColor Cyan
    }

    Write-Host "Building web app..." -ForegroundColor Green
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Build failed. Aborting deployment." }

    # --- 2. Prepare remote dirs (restore write perms, wipe stale sources so removed files don't linger) ---
    Write-Host "Preparing remote directories..." -ForegroundColor Green
    ssh $DeployHost "mkdir -p $RemoteDir/web-app $RemoteDir/backend && chmod -R u+rwX $RemoteDir/backend/src $RemoteDir/web-app/dist 2>/dev/null; rm -rf $RemoteDir/backend/src $RemoteDir/web-app/dist"
    if ($LASTEXITCODE -ne 0) { throw "Failed to prepare remote directories." }

    # --- 3. Transfer frontend + backend ---
    Write-Host "Transferring frontend..." -ForegroundColor Green
    scp -r dist docker-compose.yml nginx.conf "${DeployHost}:$RemoteDir/web-app/"
    if ($LASTEXITCODE -ne 0) { throw "Frontend transfer failed." }

    Write-Host "Transferring backend..." -ForegroundColor Green
    scp -r ../backend/src ../backend/package.json ../backend/tsconfig.json "${DeployHost}:$RemoteDir/backend/"
    if ($LASTEXITCODE -ne 0) { throw "Backend transfer failed." }

    # --- 4. Fix permissions and restart containers ---
    Write-Host "Fixing permissions and restarting containers..." -ForegroundColor Green
    ssh $DeployHost "chmod -R a+rX $RemoteDir/web-app/dist $RemoteDir/backend/src && cd $RemoteDir/web-app && docker compose up -d --force-recreate"
    if ($LASTEXITCODE -ne 0) { throw "Container restart failed." }

    # --- 5. Health check: backend runs npm install + tsc on start, so allow time ---
    Write-Host "Waiting for backend to become healthy (up to 120s)..." -ForegroundColor Green
    $healthy = $false
    for ($i = 0; $i -lt 24; $i++) {
        Start-Sleep -Seconds 5
        ssh $DeployHost "docker exec r9-gps-backend wget -q -O /dev/null http://localhost:3000/api/sessions 2>/dev/null"
        if ($LASTEXITCODE -eq 0) { $healthy = $true; break }
        Write-Host "  ...still starting ($(($i + 1) * 5)s)"
    }
    if (-not $healthy) {
        Write-Host "Backend did not become healthy. Recent logs:" -ForegroundColor Red
        ssh $DeployHost "docker logs --tail 40 r9-gps-backend 2>&1"
        throw "Deployment failed: backend unhealthy."
    }

    Write-Host "Deployment complete! Backend healthy." -ForegroundColor Green
    if ($PublicUrl) { Write-Host "App is live at $PublicUrl" -ForegroundColor Green }
}
catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
finally {
    Pop-Location
}
