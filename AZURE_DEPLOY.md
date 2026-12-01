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
