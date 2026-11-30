# Deploying RL Physics Lab to Azure (Static Web Apps + Optional Dedicated Server)

## 1. Zero-Server Online Play (Azure Static Web Apps / Vercel)
Your frontend already includes **zero-server WebRTC P2P multiplayer (`1v1`, `2v2`, `3v3`)** plus `public/staticwebapp.config.json` (which sets `Content-Type: application/wasm` for `/rocketsim.wasm`).

Simply push to `main`:
- Click **Online** → **P2P Room (Zero Server)** → **Create Room**
- Click **Copy Invite Link** and send it to friends (`https://<your-app>.azurestaticapps.net/?room=XXXXXX`)
- Works immediately with **$0 backend cost**!

---

## 2. Optional: Deploy the Dedicated 120Hz Server (Public Quick Match & Fair Ping)
The `server/` folder runs the **exact same 120Hz Bullet 3.24 + RocketSim WASM engine** inside Node.js 22 with public **1v1 / 2v2 / 3v3 Quick Match** queues and custom rooms.

### Local Run
```bash
cd server
npm install
npm start
# WebSocket listens on ws://localhost:8787 (health check: http://localhost:8787/health)
```

### Deploy to Azure Container Apps (Recommended — Built-In WebSockets + WSS TLS)
From the repository root:
```bash
az login
az containerapp up \
  --name rl-physics-server \
  --resource-group <your-resource-group> \
  --location eastus \
  --source . \
  --dockerfile server/Dockerfile \
  --target-port 8787 \
  --ingress external
```
Then copy the generated HTTPS domain (e.g. `rl-physics-server.<region>.azurecontainerapps.io`) and:
1. Either paste `wss://rl-physics-server.<region>.azurecontainerapps.io` directly into **Online → Dedicated Server → Server URL**, **OR**
2. Set `VITE_WS_URL=wss://rl-physics-server.<region>.azurecontainerapps.io` in your Azure Static Web App / GitHub Actions environment variables so it is pre-filled for every visitor automatically!
