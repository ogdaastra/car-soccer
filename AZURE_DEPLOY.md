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

## 3. Goal Horn Gallery Storage (Recommended)
The Garage's **Horn Studio** lets signed-in players cut a section (up to 8 s) from their own song, save it to their account and share it in a public gallery. Everyone in an online match then hears that horn when its owner scores. The clips are served by the same managed function app at `/api/horns`.

To keep saved horns permanently, give the API an Azure Storage account:

1. Create a Storage account (Standard, LRS is plenty) in the Azure Portal, then copy its **Connection string** under **Security + networking → Access keys**.
2. In your Static Web App, open **Settings → Environment variables**, and add:
   - `HORN_STORAGE_CONNECTION_STRING` = that connection string
   - optional `HORN_STORAGE_CONTAINER` = blob container name (default `goal-horns`; it's created automatically and stays private, because clips are streamed through the API)
3. Save. The next API request picks it up.

Without this setting the gallery still works, but clips are kept in memory, so they disappear whenever Azure restarts the function app. The Horn Studio shows a warning while that's the case.

Limits enforced by the API: sign-in is required to upload or delete; each clip is at most 640 KB and 8.5 s long; each player can keep 12 horns; uploads are rate-limited to one every 8 seconds. Account names are shown without the email part.
