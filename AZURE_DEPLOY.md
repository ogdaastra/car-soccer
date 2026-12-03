# Hosting Online Multiplayer 100% on Azure

## 1. Built-In Azure Static Web Apps Online (Default — Zero Extra Setup)
Your existing Azure Static Web App (`*.azurestaticapps.net`) now hosts **100% of online multiplayer on the exact same Azure domain** via the built-in Managed Function at `api/` (`/api/signal`) — **zero third-party signaling servers** (`peerjs.com`, Vercel, etc. are never contacted!).

How it works automatically after pushing to `main`:
- **Same-Origin WebRTC Signaling (`/api/signal`)**: Connects players directly peer-to-peer on office/school LANs or home networks (`< 2 ms` LAN latency, 60Hz snapshots) even when external STUN servers are blocked.
- **Automatic Firewall-Safe HTTPS Relay Fallback**: If a corporate/school firewall also blocks WebRTC UDP, guests automatically switch to pure HTTPS port 443 relay through `/api/signal` (or you can select **Firewall-Safe HTTPS Only** in the **Online** menu).
- **Live Azure Rooms Browser**: Colleagues opening the same Azure link see active rooms immediately under **Live Rooms on This Azure Site** and can join in one click (6-letter room codes and `?room=XXXXXX` invite links also work).

---

## 2. Optional Upgrade: Single-Origin Dedicated 120Hz Azure Server
If you ever want a dedicated authoritative 120Hz WebSocket server (fair ping across offices + public `1v1` / `2v2` / `3v3` Quick Match queues), `server/Dockerfile` builds an **all-in-one single-origin container** serving both the 3D frontend (`dist/`) and `wss://` WebSockets on one Azure domain (`*.azurecontainerapps.io` or `*.azurewebsites.net`).

### Deploy to Azure Container Apps
From the repository root:
```bash
az login
az containerapp up \
  --name rl-physics-azure \
  --resource-group <your-resource-group> \
  --location eastus \
  --source . \
  --dockerfile server/Dockerfile \
  --target-port 8787 \
  --ingress external
```
Open the generated `https://rl-physics-azure.<region>.azurecontainerapps.io` link directly — the app automatically detects `/health` (`ws: true`) and pre-configures same-origin `wss://<host>/ws` with zero external domains!

---

## 3. Goal Horn Gallery (Free, No Setup)
The Garage's **Horn Studio** lets signed-in players cut a section (up to 8 s) from their own song, save it to their account and share it in a public gallery. Everyone in an online match then hears that horn when its owner scores.

Horns are stored in this GitHub repository, so there's nothing to pay for and no keys to set:

1. A new horn is held in memory by `/api/horns` and works straight away.
2. Every 10 minutes the **Goal horn gallery sync** Action (`.github/workflows/horn-gallery.yml`) picks it up and commits it to `horn-gallery/` using the workflow's built-in `GITHUB_TOKEN`. Those commits don't redeploy the site.
3. From then on the API reads it back from the repo, so horns survive restarts and ship with the code.

Things to know:
- The repository must stay **public** (the API reads `horn-gallery/` from `raw.githubusercontent.com`).
- GitHub pauses scheduled workflows after 60 days with no repository activity. If that happens, re-enable it from the repo's **Actions** tab. You can also run it any time with **Run workflow**.
- If the site's URL changes, update `SITE_URL` at the top of the workflow.
- To take a horn down, delete its entry from `horn-gallery/index.json` and its file from `horn-gallery/clips/`.
- Optional app settings: `HORN_GALLERY_REPO` (default `ogdaastra/car-soccer`, or `off` for memory only) and `HORN_GALLERY_BRANCH` (default `main`).

Limits enforced by the API: sign-in is required to upload or delete; each clip is at most 640 KB and 8.5 s long; each player can keep 12 horns; the gallery holds up to 400; uploads are rate-limited. Owners are stored as one-way keys, and account names are shown without the email part.
