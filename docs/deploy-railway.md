# Deploy Jarvis to Railway (always on, for phone + laptop)

About 15 minutes, once. After this, Jarvis lives at one HTTPS address that your phone and laptop
both use, with one shared history and memory.

**Cost:** Railway's Hobby plan is US$5/month, which includes $5 of usage; a single small Jarvis
service usually fits in that. Storage is $0.15/GB/month (Jarvis's database is tiny). Claude API
usage is billed separately by Anthropic. Check current prices at https://railway.com/pricing.

## 1. Get a Claude API key

In the Claude Console (https://platform.claude.com), create an API key and add a little credit.
Keep the key handy for step 3. (`ant auth login` is for your own laptop; a server needs a key.)

## 2. Create the service

1. Sign up at https://railway.com and choose the Hobby plan.
2. **New Project → Deploy from GitHub repo →** pick `Personal-Jarvis`. Railway reads
   `railway.toml` and builds the `Dockerfile`.
3. Pick the branch to deploy in the service's **Settings → Source** (the default branch, or
   `main` once it exists).

## 3. Set variables

Service → **Variables**:

| Variable | Value |
|---|---|
| `ANTHROPIC_API_KEY` | your key from step 1 |
| `JARVIS_PASSWORD` | a long password you'll type once per device |
| `JARVIS_SECRET` | any long random string (e.g. from a password manager) |
| `JARVIS_USER_NAME` | `Sharad` |

Recommended for the talking face: `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` (free tier; see
"Natural voice and accurate lip-sync" in the README).

Optional: `JARVIS_EFFORT` (`medium` by default), `JARVIS_MODEL`, `JARVIS_TIMEZONE`, `JARVIS_CURRENCY`.

## 4. Attach storage (important)

Without this, Jarvis forgets everything on each redeploy.

Right-click the service (or Command palette) → **Attach volume** → mount path **`/data`**.

## 5. Get your address

Service → **Settings → Networking → Generate Domain**. You get something like
`https://jarvis-production-xxxx.up.railway.app`. Open it, sign in with `JARVIS_PASSWORD`.

## 6. Install on your devices

- **iPhone:** open the address in Safari → Share → *Add to Home Screen*.
- **Android:** open it in Chrome → menu → *Install app*.
- **Laptop:** open it in Chrome or Edge → install icon in the address bar (or just bookmark it).
- **Terminal (optional):** `JARVIS_SERVER_URL=https://<your address> JARVIS_PASSWORD=... jarvis`

Each device stays signed in for 90 days. Changing `JARVIS_PASSWORD` signs every device out.

## Backups

Your data is one SQLite file at `/data/jarvis.db` on the volume. Railway can back up volumes
(service → Backups); turn on a schedule there.
