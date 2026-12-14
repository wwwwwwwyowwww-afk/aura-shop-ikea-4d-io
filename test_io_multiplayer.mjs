import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';

const INDEX_PATH = '/home/antigravity/aura-shop-ikea-io/public/index.html';
const SERVER_PATH = '/home/antigravity/aura-shop-ikea-io/server.mjs';
const PORT = 4189;

// 1. Syntax checks
execFileSync('node', ['--check', SERVER_PATH], { stdio: 'pipe' });
const html = fs.readFileSync(INDEX_PATH, 'utf8');
const modMatch = html.match(/<script type="module">([\s\S]*?)<\/script>/);
if (!modMatch) throw new Error('Module script not found in public/index.html');
execFileSync('node', ['--check', '--input-type=module'], { input: modMatch[1], stdio: 'pipe' });

// 2. Duplicate ID check
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
const seen = new Set(), dupes = [];
for (const id of ids) {
  if (seen.has(id)) dupes.push(id);
  seen.add(id);
}
if (dupes.length) throw new Error(`Duplicate DOM IDs: ${dupes.join(', ')}`);

// 3. Spawn live server and verify static + PWA + 2-client WebSocket multiplayer
const proc = spawn('node', [SERVER_PATH], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return await r.json();
    } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server failed to become healthy');
}

function connectClient(label) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const messages = [];
    ws.addEventListener('message', ev => {
      try { messages.push(JSON.parse(ev.data)); } catch (_) {}
    });
    ws.addEventListener('open', () => resolve({ label, ws, messages }));
    ws.addEventListener('error', err => reject(err));
  });
}

async function waitForMsg(client, pred, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = client.messages.find(pred);
    if (found) return found;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for message on ${client.label}; got: ${JSON.stringify(client.messages.map(m => m.type))}`);
}

try {
  const health0 = await waitForHealth();
  if (!health0.ok) throw new Error('Health check returned not ok');

  for (const [asset, expectedType] of [
    ['/', 'text/html'],
    ['/manifest.json', 'application/manifest+json'],
    ['/sw.js', 'text/javascript'],
    ['/icon.svg', 'image/svg+xml'],
    ['/icon-192.png', 'image/png'],
    ['/icon-512.png', 'image/png']
  ]) {
    const res = await fetch(`http://127.0.0.1:${PORT}${asset}`);
    if (!res.ok) throw new Error(`Asset ${asset} returned ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes(expectedType)) throw new Error(`Asset ${asset} bad content-type: ${ct}`);
  }

  const c1 = await connectClient('Alice');
  const c2 = await connectClient('Bob');

  c1.ws.send(JSON.stringify({ type: 'join', name: 'Alice', room: 'arena-test' }));
  const w1 = await waitForMsg(c1, m => m.type === 'welcome');

  c2.ws.send(JSON.stringify({ type: 'join', name: 'Bob', room: 'arena-test' }));
  const w2 = await waitForMsg(c2, m => m.type === 'welcome');
  await waitForMsg(c1, m => m.type === 'join' && m.player?.id === w2.id);

  // State sync on floor 2
  c1.ws.send(JSON.stringify({ type: 'state', floor: 2, x: 24, y: 0, z: 54, yaw: 0.5, hp: 500, maxHp: 500, score: 5 }));
  c2.ws.send(JSON.stringify({ type: 'state', floor: 2, x: 28, y: 0, z: 56, yaw: -0.4, hp: 500, maxHp: 500, score: 3 }));
  const snap = await waitForMsg(c1, m => m.type === 'snapshot' && m.players.length === 2);

  // Shot relay
  c1.ws.send(JSON.stringify({ type: 'shot', start: [24, 1.7, 54], end: [28, 1.2, 56], color: 0xfacc15, sniper: true }));
  const shot = await waitForMsg(c2, m => m.type === 'shot' && m.id === w1.id && m.sniper === true);

  // PvP hit + death -> kill leaderboard update
  c1.ws.send(JSON.stringify({ type: 'hit', targetId: w2.id, dmg: 120, isHS: true, weaponName: '狂龍 AWP', weaponIcon: '⚡' }));
  const dmg = await waitForMsg(c2, m => m.type === 'damage' && m.fromId === w1.id && m.dmg === 120 && m.isHS === true);

  c2.ws.send(JSON.stringify({ type: 'died', killerId: w1.id, isHS: true, weaponName: '狂龍 AWP', weaponIcon: '⚡' }));
  const kill = await waitForMsg(c1, m => m.type === 'kill' && m.killerId === w1.id && m.victimId === w2.id);
  const top = kill.leaderboard?.[0];
  if (!top || top.id !== w1.id || top.kills !== 1) throw new Error(`Bad leaderboard after kill: ${JSON.stringify(kill.leaderboard)}`);

  const healthActive = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
  if (healthActive.rooms !== 1 || healthActive.players !== 2) throw new Error(`Unexpected health count: ${JSON.stringify(healthActive)}`);

  c2.ws.close();
  await waitForMsg(c1, m => m.type === 'leave' && m.id === w2.id);
  c1.ws.close();
  await new Promise(r => setTimeout(r, 120));
  const healthEmpty = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
  if (healthEmpty.rooms !== 0 || healthEmpty.players !== 0) throw new Error(`Room cleanup failed: ${JSON.stringify(healthEmpty)}`);

  console.log(JSON.stringify({
    ok: true,
    totalIds: ids.length,
    dupes,
    healthActive,
    healthEmpty,
    snapshotPlayers: snap.players.length,
    shotRelayed: Boolean(shot),
    damageReceived: dmg.dmg,
    leaderboardTop: top
  }, null, 2));
} finally {
  proc.kill('SIGTERM');
}
