# Deploy script for R9 GPS Logger Web App
Write-Host "Building web app..." -ForegroundColor Green
npm run build

if ($LASTEXITCODE -ne 0) {
    Write-Host "Build failed. Aborting deployment." -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host "Transferring frontend to Homelab..." -ForegroundColor Green
scp -r dist art@100.75.201.72:~/r9-gps-logger/web-app/
scp docker-compose.yml nginx.conf art@100.75.201.72:~/r9-gps-logger/web-app/

Write-Host "Transferring backend to Homelab..." -ForegroundColor Green
ssh art@100.75.201.72 "mkdir -p ~/r9-gps-logger/backend"
scp -r ../backend/src ../backend/package.json ../backend/tsconfig.json art@100.75.201.72:~/r9-gps-logger/backend/

Write-Host "Fixing permissions and restarting containers..." -ForegroundColor Green
ssh art@100.75.201.72 "chmod -R a+rX ~/r9-gps-logger/web-app/dist && cd ~/r9-gps-logger/web-app && docker compose up -d --build --force-recreate"

Write-Host "Deployment complete! App is live at https://art-xps-13-9360.tail6a7080.ts.net/" -ForegroundColor Green
