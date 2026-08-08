# deploy.ps1 — Deploy Artist Store to AWS
# Run from VS Code terminal

$PROJECT_NAME = "artist-store"
$AWS_REGION = "us-east-1"
$FRONTEND_BUCKET = "$PROJECT_NAME-frontend"
$ASSETS_BUCKET = "$PROJECT_NAME-assets"

Write-Host "🎨 Deploying Artist Store to AWS..." -ForegroundColor Cyan

# 1. Build frontend (if using a build step)
# npm run build

# 2. Deploy frontend to S3
Write-Host "📦 Uploading frontend to S3..." -ForegroundColor Yellow
aws s3 sync public/ "s3://$FRONTEND_BUCKET/" --delete --acl public-read
aws s3 sync public/ "s3://$FRONTEND_BUCKET/" --delete --acl public-read --content-type "text/html" --exclude "*" --include "*.html"

# 3. Deploy backend to EC2
Write-Host "🚀 Deploying backend to EC2..." -ForegroundColor Yellow
# Copy server files to EC2
scp -r server.js package.json .env ec2-user@<EC2_IP>:~/artist-store/
ssh ec2-user@<EC2_IP> "cd ~/artist-store && npm install --production && pm2 restart artist-store"

# 4. Invalidate CloudFront cache (if using CloudFront)
Write-Host "🔄 Invalidating CloudFront cache..." -ForegroundColor Yellow
aws cloudfront create-invalidation --distribution-id <DISTRIBUTION_ID> --paths "/*"

Write-Host "✅ Deployment complete!" -ForegroundColor Green
Write-Host "   Frontend: http://$FRONTEND_BUCKET.s3-website.$AWS_REGION.amazonaws.com"
