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

When `STORAGE_URL` is set (see section 4), horns are saved in your private Blob container and the steps below don't apply. Without it, horns are stored in this GitHub repository:

1. A new horn is held in memory by `/api/horns` and works straight away.
2. Every 10 minutes the **Goal horn gallery sync** Action (`.github/workflows/horn-gallery.yml`) picks it up and commits it to `horn-gallery/` using the workflow's built-in `GITHUB_TOKEN`. Those commits don't redeploy the site.
3. From then on the API reads it back from the repo, so horns survive restarts and ship with the code.

Things to know:
- The repository must stay **public** (the API reads `horn-gallery/` from `raw.githubusercontent.com`).
- GitHub pauses scheduled workflows after 60 days with no repository activity. If that happens, re-enable it from the repo's **Actions** tab. You can also run it any time with **Run workflow**.
- If the site's URL changes, update `SITE_URL` at the top of the workflow.
- To take a horn down, delete its entry from `horn-gallery/index.json` and its file from `horn-gallery/clips/`.
- Optional app settings: `HORN_GALLERY_REPO` (default `ogdaastra/car-soccer`, or `off` for memory only) and `HORN_GALLERY_BRANCH` (default `main`).

Limits enforced by the API: uploading needs **beta**, or upload access granted in the admin panel (banned players can't upload); deleting needs sign-in; clips must be **MP3** (checked by reading the file itself, so zips and other files are refused), at most **256 KB** and 8.5 s long; each player can keep 12 horns; the gallery holds up to 400; uploads are rate-limited. Owners are stored as one-way keys, and account names are shown without the email part.

---

## 4. Admin Panel and Player Registry
Signed-in players are recorded in a small player registry, and admins can manage them from an **Admin panel**. To open it, sign in as an admin, then use **Admin panel** in the account menu or go to `/#admin`.

What it does today:
- **Players**: everyone who has signed in, with first/last seen, visits and beta status. You can search, filter (Beta / No beta / Banned) and sort.
- **Beta**: set a player to *Automatic*, *Granted* or *Revoked*. Automatic means beta if they first signed in before the cutoff, or if their device already held a beta reward from before the registry existed. The device reward only counts in the account's first 24 h in the registry, and the panel lists it as `device` so you can revoke it.
- **Ban**: 1, 3, 7 or 30 days, or permanently, with a reason the player sees. Banned players can still play offline but can't host or join online rooms or add horns to the gallery. **Unban** lifts it straight away.
- **Goal horn uploads**: *Automatic* (beta players can upload), *Allowed* or *Blocked*.
- **Level and crates**: see a player's level and unopened crates, set their level (this doesn't give the crates for the levels skipped), give Nitro Cans, Bottles or Tanks, or remove their crates.
- **Garage**: **Edit garage** shows every part in the game, by type and rarity, and which ones the player owns. Click parts to give or take them away, or use *Give all*, *Give everything* or *Back to starters*, then **Save changes**. Starter parts can't be removed, and beta parts follow the player's beta setting. **Reset progress** puts the player back to level 0 with only the starters.
- **Admin note**: a private note on any player.
- **Audit log**: every admin action, newest first.

More tools (live rooms, horn gallery moderation, announcements, reports) are already in the sidebar as placeholders. Each one is a section in `src/ui/admin/adminPanel.ts`.

### Who is an admin
Only the GitHub account **ogdaastra**, signed in with GitHub. This is fixed in code (`ADMIN_LOGIN` in `api/src/usersCore.js`). No app setting, Static Web Apps role or Microsoft account can grant admin. Everyone else gets 403 from the admin API and never sees the **Admin panel** button.

The admin API is `/api/manage/*` (the Functions host reserves `/api/admin`). It checks admin status on the server for every request, so the panel itself grants nothing.

### Storage (set this up)
Player data and goal horns live in one **private** Blob container (e.g. `registry`), never in this public repo:
- `registry/users.json`: the player registry
- `registry/horns/index.json` and `registry/horns/clips/<id>.mp3`: the horn gallery

1. Create a Storage account (Standard LRS is fine) and a **private** container, e.g. `registry`.
2. Open the container → **Shared access tokens**. Choose **Read, Add, Create, Write, Delete** (List isn't needed), set a long expiry, and click **Generate SAS token and URL**. Copy the **Blob SAS URL**. It looks like `https://<account>.blob.core.windows.net/registry?sp=racwd&...&sr=c&sig=...`.
3. In **Static Web App → Environment variables**, add `STORAGE_URL` = that URL and save. Remove the old `USERS_BLOB_URL` (or leave it; `STORAGE_URL` wins).
4. Check `/api/users/health`: it should say `"ok": true`, and `read`, `write` and `delete` should all be ok. It never shows the key.

If `STORAGE_URL` isn't set, the registry falls back to `USERS_BLOB_URL` (one file), or to memory, which resets when the API restarts. Horns then fall back to the GitHub-repo gallery. Concurrent writes are safe (ETags and retries).

Other settings:
- `BETA_CUTOFF` (optional): ISO time for the beta cutoff. The default is `2026-12-04T14:30:00Z`, which is 2:30 pm UK time on 4 December 2026. Keep it in sync with `BETA_ENDS_AT` in `src/account/beta.ts`.

Privacy: the registry stores the user id, a display name (the part before any `@`), the provider, timestamps, beta and ban state, level, crates and owned parts, and admin notes. It never stores email addresses.
