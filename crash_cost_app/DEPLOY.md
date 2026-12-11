# Deploying Maryland Crash Costs (Fly.io)

Production is a **single Docker image**: Vite static files + FastAPI/DuckDB + baked-in `data_cache/`.

**Live app:** [https://crash-cost-md.fly.dev](https://crash-cost-md.fly.dev)

---

## Prerequisites

1. **Prepared `data_cache/`** — run `python prepare_data.py` from `backend/` (requires source data on disk; not in this repo).
2. **[flyctl](https://fly.io/docs/hands-on/install-flyctl/)** installed.
3. **Docker** (optional, for local image smoke test).

---

## 1. Smoke-test locally

From this folder (`crash_cost_app/`):

```powershell
docker build -t crash-cost-md .
docker run --rm -p 8080:8080 crash-cost-md
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Health: `/api/health`.

---

## 2. Fly.io deploy

```powershell
fly auth login
fly deploy
```

`data_cache/` must exist locally when you deploy — it is gitignored but included in the Docker build context.

```powershell
fly open
fly status
fly logs
```

Config: `fly.toml` (`crash-cost-md`, region `iad`).

---

## 3. Clone from GitHub

```powershell
git clone https://github.com/mSorak/md_crash_costs.git
cd md_crash_costs/crash_cost_app
```

Build `data_cache/` locally, then `fly deploy` from this directory.

---

## 4. Updates

| Change | Action |
|--------|--------|
| App code | `git pull`, `fly deploy` |
| Source crash data | Re-run `prepare_data.py`, then `fly deploy` |

---

## 5. Custom domain (optional)

```powershell
fly certs add your.domain.example
```

Add the DNS record Fly prints. TLS is automatic.

---

## Staging and automated deploys (refresh, December 2026)

There are two Fly apps built from the same image:

| App | URL | Config | Deployed by |
|---|---|---|---|
| `crash-cost-md` (production) | crash-cost-md.fly.dev | `fly.toml` | `deploy` workflow, by hand, `target=production`, from `main` only |
| `crash-cost-md-staging` | crash-cost-md-staging.fly.dev | `fly.staging.toml` | `deploy` workflow: every push to `refresh`, each new hub data release, or by hand from any branch |

Staging asks for a password (Fly secret `STAGING_PASSWORD`; any user name) and sends `X-Robots-Tag: noindex`.
`/api/health` stays open for Fly's checks.

**Data.** `scripts/get_data.py` fills `data_cache/` from a hub release in Cloudflare R2
(`exports/crash-cost-md/<release_id>/`), the latest by default. `--fixture` writes synthetic data with no
credentials. `prepare_data.py` is kept only until the first hub release replaces it.

**One-time setup** (Matt):

```powershell
fly apps create crash-cost-md-staging
fly secrets set STAGING_PASSWORD=<choose one> -a crash-cost-md-staging
fly tokens create deploy -a crash-cost-md-staging   # -> GitHub secret FLY_TOKEN_STAGING
fly tokens create deploy -a crash-cost-md           # -> GitHub secret FLY_TOKEN_PROD
```

GitHub secrets in this repo (Settings → Secrets and variables → Actions):
`FLY_TOKEN_STAGING`, `FLY_TOKEN_PROD`, `R2_ENDPOINT`, and a **read-only** R2 token for bucket `pn-data` as
`R2_READ_ACCESS_KEY_ID` and `R2_READ_SECRET_ACCESS_KEY`. This repo is public: its Actions logs are public too,
so workflows print only release ids and counts.
