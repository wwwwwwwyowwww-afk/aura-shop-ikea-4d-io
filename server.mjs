import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const PORT = Number(process.env.PORT || 4180);

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 32 * 1024;
const MAX_PLAYERS_PER_ROOM = 24;
const BROADCAST_INTERVAL_MS = 66; // ~15 Hz room state sync
const PALETTE = [0x38bdf8, 0xf59e0b, 0xa855f7, 0x10b981, 0xec4899, 0xf97316, 0x6366f1, 0xeab308];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

// roomId -> Map<playerId, client>
const rooms = new Map();
let nextClientSeq = 1;

function sanitizeName(raw) {
  const s = String(raw || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 18);
  return s || `玩家_${Math.floor(1000 + Math.random() * 9000)}`;
}

function sanitizeRoom(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
  return s || 'global';
}

function clampNum(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function encodeWsFrame(data, opcode = 0x1) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendJson(client, obj) {
  if (!client || client.closed || client.socket.destroyed) return;
  try {
    client.socket.write(encodeWsFrame(JSON.stringify(obj), 0x1));
  } catch (_) {}
}

function broadcastRoom(roomId, obj, excludeId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const frame = encodeWsFrame(JSON.stringify(obj), 0x1);
  for (const [id, c] of room.entries()) {
    if (id === excludeId || c.closed || c.socket.destroyed) continue;
    try { c.socket.write(frame); } catch (_) {}
  }
}

function serializePlayer(c) {
  return {
    id: c.id,
    name: c.name,
    color: c.color,
    floor: c.state.floor,
    x: c.state.x,
    y: c.state.y,
    z: c.state.z,
    yaw: c.state.yaw,
    crouching: c.state.crouching,
    driving: c.state.driving,
    carX: c.state.carX,
    carZ: c.state.carZ,
    carYaw: c.state.carYaw,
    slot: c.state.slot,
    evolved: c.state.evolved,
    armorUnlocked: c.state.armorUnlocked,
    armorEvolved: c.state.armorEvolved,
    hp: c.state.hp,
    maxHp: c.state.maxHp,
    armor: c.state.armor,
    score: c.state.score,
    kills: c.kills
  };
}

function buildLeaderboard(roomId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  return [...room.values()]
    .map(c => ({ id: c.id, name: c.name, kills: c.kills, score: c.state.score, floor: c.state.floor }))
    .sort((a, b) => (b.kills - a.kills) || (b.score - a.score))
    .slice(0, 10);
}

function removeClient(client) {
  if (client.closed) return;
  client.closed = true;
  if (client.roomId && rooms.has(client.roomId)) {
    const room = rooms.get(client.roomId);
    room.delete(client.id);
    if (room.size === 0) {
      rooms.delete(client.roomId);
    } else {
      broadcastRoom(client.roomId, {
        type: 'leave',
        id: client.id,
        name: client.name,
        leaderboard: buildLeaderboard(client.roomId)
      });
    }
  }
  try { client.socket.destroy(); } catch (_) {}
}

function handleMessage(client, rawText) {
  let msg;
  try { msg = JSON.parse(rawText); } catch (_) { return; }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'join') {
    if (client.roomId && rooms.has(client.roomId)) {
      const oldRoom = rooms.get(client.roomId);
      oldRoom.delete(client.id);
      if (oldRoom.size === 0) rooms.delete(client.roomId);
      else broadcastRoom(client.roomId, { type: 'leave', id: client.id, name: client.name, leaderboard: buildLeaderboard(client.roomId) });
    }
    const targetRoomId = sanitizeRoom(msg.room);
    if (!rooms.has(targetRoomId)) rooms.set(targetRoomId, new Map());
    const room = rooms.get(targetRoomId);
    if (room.size >= MAX_PLAYERS_PER_ROOM) {
      sendJson(client, { type: 'error', message: `房間「${targetRoomId}」已滿（上限 ${MAX_PLAYERS_PER_ROOM} 人）` });
      return;
    }
    client.name = sanitizeName(msg.name);
    client.roomId = targetRoomId;
    room.set(client.id, client);

    sendJson(client, {
      type: 'welcome',
      id: client.id,
      room: targetRoomId,
      color: client.color,
      players: [...room.values()].filter(o => o.id !== client.id).map(serializePlayer),
      leaderboard: buildLeaderboard(targetRoomId)
    });
    broadcastRoom(targetRoomId, {
      type: 'join',
      player: serializePlayer(client),
      leaderboard: buildLeaderboard(targetRoomId)
    }, client.id);
    return;
  }

  if (!client.roomId || !rooms.has(client.roomId)) return;
  const room = rooms.get(client.roomId);

  if (msg.type === 'state') {
    client.state.floor = Math.round(clampNum(msg.floor, 0, 2, 0));
    client.state.x = clampNum(msg.x, -70, 565, 0);
    client.state.y = clampNum(msg.y, -2, 80, 0);
    client.state.z = clampNum(msg.z, -225, 225, 0);
    client.state.yaw = clampNum(msg.yaw, -Math.PI * 20, Math.PI * 20, 0);
    client.state.crouching = Boolean(msg.crouching);
    client.state.driving = Boolean(msg.driving);
    client.state.carX = clampNum(msg.carX, -70, 565, 0);
    client.state.carZ = clampNum(msg.carZ, -225, 225, 0);
    client.state.carYaw = clampNum(msg.carYaw, -Math.PI * 20, Math.PI * 20, 0);
    client.state.slot = Math.round(clampNum(msg.slot, 1, 9, 1));
    client.state.evolved = Boolean(msg.evolved);
    client.state.armorUnlocked = Boolean(msg.armorUnlocked);
    client.state.armorEvolved = Boolean(msg.armorEvolved);
    client.state.hp = Math.round(clampNum(msg.hp, 0, 500, 500));
    client.state.maxHp = Math.round(clampNum(msg.maxHp, 100, 500, 500));
    client.state.armor = Math.round(clampNum(msg.armor, 0, 200, 0));
    client.state.score = Math.round(clampNum(msg.score, 0, 1_000_000, client.state.score));
    if (msg.name) client.name = sanitizeName(msg.name);
    client.dirty = true;
    return;
  }

  if (msg.type === 'shot') {
    const now = Date.now();
    if (now - client.lastShotAt < 35) return;
    client.lastShotAt = now;
    broadcastRoom(client.roomId, {
      type: 'shot',
      id: client.id,
      floor: client.state.floor,
      start: [clampNum(msg.start?.[0], -70, 565), clampNum(msg.start?.[1], -5, 160), clampNum(msg.start?.[2], -225, 225)],
      end: [clampNum(msg.end?.[0], -70, 565), clampNum(msg.end?.[1], -5, 160), clampNum(msg.end?.[2], -225, 225)],
      color: Number.isFinite(Number(msg.color)) ? Number(msg.color) : 0xfacc15,
      sniper: Boolean(msg.sniper)
    }, client.id);
    return;
  }

  if (msg.type === 'hit') {
    const target = room.get(String(msg.targetId || ''));
    if (!target || target.id === client.id || target.closed) return;
    if (target.state.floor !== client.state.floor) return;
    const dmg = Math.round(clampNum(msg.dmg, 1, 260, 0));
    if (dmg <= 0) return;
    const now = Date.now();
    if (now - client.lastHitAt < 25) return; // allow shotgun pellets gently while blocking floods
    client.lastHitAt = now;
    sendJson(target, {
      type: 'damage',
      fromId: client.id,
      fromName: client.name,
      dmg,
      isHS: Boolean(msg.isHS),
      weaponName: String(msg.weaponName || '武器').slice(0, 20),
      weaponIcon: String(msg.weaponIcon || '🔫').slice(0, 6)
    });
    return;
  }

  if (msg.type === 'died') {
    const killer = room.get(String(msg.killerId || ''));
    if (killer && killer.id !== client.id && !killer.closed) {
      killer.kills += 1;
      killer.state.score += 10;
    }
    broadcastRoom(client.roomId, {
      type: 'kill',
      killerId: killer ? killer.id : '',
      killerName: killer ? killer.name : String(msg.killerName || '競技場怪物').slice(0, 20),
      victimId: client.id,
      victimName: client.name,
      isHS: Boolean(msg.isHS),
      weaponName: String(msg.weaponName || '武器').slice(0, 20),
      weaponIcon: String(msg.weaponIcon || '💀').slice(0, 6),
      leaderboard: buildLeaderboard(client.roomId)
    });
    return;
  }

  if (msg.type === 'ping') {
    sendJson(client, { type: 'pong', ts: Number(msg.ts) || Date.now() });
  }
}

setInterval(() => {
  for (const [roomId, room] of rooms.entries()) {
    if (room.size === 0) continue;
    const list = [];
    for (const c of room.values()) {
      list.push(serializePlayer(c));
      c.dirty = false;
    }
    broadcastRoom(roomId, {
      type: 'snapshot',
      players: list,
      leaderboard: buildLeaderboard(roomId)
    });
  }
}, BROADCAST_INTERVAL_MS);

function serveStatic(req, res) {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (urlObj.pathname === '/health') {
    let totalPlayers = 0;
    for (const r of rooms.values()) totalPlayers += r.size;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: totalPlayers }));
    return;
  }

  let reqPath = decodeURIComponent(urlObj.pathname);
  if (reqPath === '/') reqPath = '/index.html';
  const filePath = path.resolve(PUBLIC_DIR, `.${reqPath}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const ct = ext === '.json' && reqPath.includes('manifest')
      ? 'application/manifest+json; charset=utf-8'
      : (MIME_TYPES[ext] || 'application/octet-stream');
    res.writeHead(200, {
      'Content-Type': ct,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(content);
  });
}

const server = http.createServer(serveStatic);

server.on('upgrade', (req, socket) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (urlObj.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const key = req.headers['sec-websocket-key'];
  if (!key || typeof key !== 'string') {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n'
  ].join('\r\n'));

  const id = `p_${nextClientSeq++}`;
  const client = {
    id,
    name: `玩家_${1000 + (nextClientSeq * 37) % 8999}`,
    color: PALETTE[(nextClientSeq - 1) % PALETTE.length],
    roomId: null,
    socket,
    closed: false,
    dirty: false,
    kills: 0,
    lastShotAt: 0,
    lastHitAt: 0,
    state: {
      floor: 0, x: -34, y: 0, z: 21, yaw: 0,
      crouching: false, driving: false, carX: 0, carZ: 0, carYaw: 0,
      slot: 1, evolved: false, armorUnlocked: false, armorEvolved: false,
      hp: 500, maxHp: 500, armor: 0, score: 0
    }
  };

  let buffer = Buffer.alloc(0);
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) { removeClient(client); return; }
        payloadLen = Number(bigLen);
        offset = 10;
      }
      if (payloadLen > MAX_FRAME_BYTES) { removeClient(client); return; }

      const totalLen = offset + (masked ? 4 : 0) + payloadLen;
      if (buffer.length < totalLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(totalLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
      }

      if (opcode === 0x8) {
        try { socket.write(encodeWsFrame(Buffer.alloc(0), 0x8)); } catch (_) {}
        removeClient(client);
        return;
      } else if (opcode === 0x9) {
        try { socket.write(encodeWsFrame(payload, 0xA)); } catch (_) {}
      } else if (opcode === 0x1) {
        handleMessage(client, payload.toString('utf8'));
      }
    }
  });

  socket.on('close', () => removeClient(client));
  socket.on('end', () => removeClient(client));
  socket.on('error', () => removeClient(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Aura Shop × IKEA 4D .io server running on http://0.0.0.0:${PORT} (WebSocket /ws)`);
});
