# Aura Shop × IKEA 4D `.io`

**Play Live (iPad / Phone / Desktop):** https://wwwwwwwyowwww-afk.github.io/aura-shop-ikea-4d-io/

Complete deployable **PWA Website + Zero-Dependency Real-Time WebSocket `.io` Multiplayer Server** built from your latest verified game build.

## Project Contents
- `server.mjs` — Zero-dependency Node.js (>= 20) static HTTP + RFC 6455 WebSocket (`/ws`) game server supporting multiple rooms, ~15 Hz state sync, live gunfire tracers, PvP damage/kill rewards, and top-10 room leaderboard.
- `public/index.html` — Latest full game build (including iPad scrolling, Weapon Bag buy/switch, Driving Car Custom Location editor, 3/F refinery red oil drums, rotating green cross medkit briefcases `+250 HP`, armor/`改·38`, 3×BOSS dual weapons, and crouch) + `.io` Lobby, 3D remote player avatars, PvP hit sync, minimap markers, and PWA registration.
- `public/manifest.json`, `public/sw.js`, `public/icon.svg`, `public/icon-192.png`, `public/icon-512.png` — Installable landscape PWA assets for iPad, iPhone, Android, and desktop.
- `Dockerfile` & `render.yaml` — Ready-to-deploy configs for Render, Fly.io, Railway, or any Node host.
- `test_io_multiplayer.mjs` — Automated syntax, PWA asset, HTTP, and 2-client WebSocket multiplayer test suite.

## 1. Run Locally
```bash
npm start
# Open http://localhost:4180 in two browser tabs, tap ".io 單機", and join the same room!
```

## 2. Publish Online as a Free `.io` Game Website
- **Option A — Full Multiplayer Website (Recommended)**: Deploy this folder to **Render** (`render.yaml`), **Railway**, or **Fly.io** (`Dockerfile`). Clients connect automatically to `wss://<your-domain>/ws` with zero setup.
- **Option B — Static Frontend (GitHub Pages / Cloudflare Pages / Netlify)**: Host the contents of `public/` on GitHub Pages for free (`https://<user>.github.io/<repo>/`). Players can play solo immediately, or paste your deployed `wss://<server>/ws` URL inside the `.io` lobby panel for online multiplayer.
- **Optional `.io` Custom Domain**: Point any domain you register (e.g., `aura4d.io`) to your Render / Cloudflare Pages / Fly.io deployment.

## 3. Turn into Installable Desktop / Mobile Software
- **PWA (Zero Cost, Instant)**: Open the live HTTPS URL on **iPad/iPhone Safari** (`Share → Add to Home Screen`) or **Chrome/Edge** (`Install App`) for full-screen landscape app mode.
- **Desktop `.exe` / `.dmg`**: Wrap `public/` with **Tauri** or **Electron** (bundle `three`, `cannon-es`, and Tailwind locally if you need 100% offline launch).
- **Mobile `.ipa` / `.apk`**: Wrap `public/` with **Capacitor** for native WebView packaging & App Store / Play Store distribution.
