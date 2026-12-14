# CI and deployment

## CI (`.github/workflows/ci.yml`)
Runs on every push to `main` and every pull request: type check, lint (reported, not blocking yet), and a production build.

## Deploying (auto, on push to `main`)
Production runs on the AWS Ubuntu VM as the pm2 app `dashboard` (`next start`), served at https://production.vamadairy.in.

Deploys are automatic. A small poller on the VM — `/home/ubuntu/deploy-dashboard.sh`, run by cron every 2 minutes — watches `origin/main`. When a **new** commit's GitHub CI (`check`) has finished **green**, it:

1. `git reset --hard origin/main`
2. `npm ci`
3. `npm run build`
4. `pm2 restart dashboard`

If the build fails, the app is left on its previous build and the poller retries on the next run. The repository is public, so the poller needs no token. Activity is logged to `/home/ubuntu/deploy-dashboard.log`.

So the whole flow is: **push to `main` → CI runs → within ~2 min of CI going green, production updates itself.** A red CI is never deployed.

**By hand, on the VM** (skips the CI gate):

    ssh <vm> 'cd /home/ubuntu/apps/Dashboard && git fetch && git reset --hard origin/main && npm ci && npm run build && pm2 restart dashboard'

## Health check
`GET /api/health` returns 200 `{"status":"ok","db":"up"}` or 503 when the database is unreachable.
Point an uptime monitor at `https://production.vamadairy.in/api/health`.
