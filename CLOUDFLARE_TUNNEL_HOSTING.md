# Cloudflare Tunnel Hosting

This app is simplest to host as one service:

- Backend API: `http://localhost:5001/api`
- Frontend static files: served by the same backend at `http://localhost:5001`
- Public subdomain: point the Cloudflare Tunnel hostname to `http://localhost:5001`

Example tunnel ingress:

```yaml
ingress:
  - hostname: schedule.yourdomain.com
    service: http://localhost:5001
  - service: http_status:404
```

Run the app:

```powershell
cd C:\DatacomdailyScheduleSystem\datacom-daily-schedule-system\backend
npm install
npm start
```

Then test locally:

```powershell
Invoke-RestMethod http://localhost:5001/api/health
```

Before going public:

- Keep `backend/.env` on the server only.
- Rotate any credentials that were committed or shared.
- Set `CORS_ORIGIN=https://schedule.yourdomain.com` if you split the frontend and backend later. With the current same-origin setup, CORS is not required.
- Confirm PostgreSQL is running and `DATABASE_URL` points to the production database.
