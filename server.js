/**
 * =========================================================================
 * JOJO WARS — Lightweight Node.js + Socket.io Club Multiplayer Server
 * =========================================================================
 * Enables true multi-laptop multiplayer over school/club Wi-Fi (LAN)
 * or online hosting with ONLY ONE dependency: `socket.io`.
 *
 * Quick Start:
 *   1. Place this file in the same folder as index.html (or coin_rush_arena.html)
 *   2. Run:  npm init -y && npm install socket.io
 *   3. Run:  node server.js
 *   4. Share the printed LAN URL (e.g. http://192.168.1.42:3000) with your club!
 * =========================================================================
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3000;
const MAX_HUMANS_PER_ROOM = 4;
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

// Locate the single-file JOJO WARS HTML build automatically
function findGameHtmlPath() {
  const candidates = ['index.html', 'coin_rush_arena.html'];
  for (const name of candidates) {
    const full = path.join(__dirname, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

// List local IPv4 addresses so club members know which URL to open
function getLanAddresses() {
  const urls = [];
  try {
    const nets = os.networkInterfaces();
    for (const ifaceName of Object.keys(nets)) {
      for (const info of nets[ifaceName] || []) {
        if (info.family === 'IPv4' && !info.internal) {
          urls.push(`http://${info.address}:${PORT}`);
        }
      }
    }
  } catch (_) {}
  return urls;
}

// In-memory rooms dictionary: roomCode -> roomState
const rooms = new Map();

// Generate a unique 4-letter room code avoiding confusing letters (I, O)
function generateRoomCode() {
  for (let tries = 0; tries < 100; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

// Clean pilot names to safe printable characters (max 14 chars)
function sanitizeName(raw) {
  const cleaned = String(raw || 'Jojo').replace(/[^\w\s\-]/g, '').trim().slice(0, 14);
  return cleaned || 'Jojo';
}

// Normalize room codes to uppercase alphanumeric (max 4 chars)
function sanitizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
}

// Build a client-safe snapshot of a room for lobby syncing
function serializeRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    inProgress: room.inProgress,
    phase: room.phase,
    config: room.config,
    members: room.members.map(m => ({
      id: m.id,
      name: m.name,
      chassisId: m.chassisId || 'classic',
      gear: m.gear || { head: null, eyes: null, back: null },
      trailId: m.trailId || 'none',
      koFxId: m.koFxId || 'classic',
      isHost: m.id === room.hostId,
      shopReady: !!m.shopReady,
    })),
  };
}

// Remove a socket from its active room and promote a new host if needed
function leaveCurrentRoom(socket, io) {
  const code = socket.data.roomCode;
  if (!code) return;
  socket.data.roomCode = null;
  socket.leave(code);

  const room = rooms.get(code);
  if (!room) return;

  const idx = room.members.findIndex(m => m.id === socket.id);
  const departing = idx >= 0 ? room.members[idx] : null;
  if (idx >= 0) room.members.splice(idx, 1);

  if (room.members.length === 0) {
    rooms.delete(code);
    return;
  }

  // Promote the next connected player if the Host disconnects
  let hostChanged = false;
  if (room.hostId === socket.id) {
    room.hostId = room.members[0].id;
    hostChanged = true;
  }

  io.to(code).emit('room:updated', serializeRoom(room));
  if (departing) {
    io.to(code).emit('room:playerLeft', {
      id: departing.id,
      name: departing.name,
      newHostId: hostChanged ? room.hostId : null,
    });
  }
  if (hostChanged) {
    io.to(code).emit('room:hostChanged', { hostId: room.hostId });
  }
}

// Fetch the validated room associated with a socket connection
function getValidatedRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return null;
  return rooms.get(code) || null;
}

// =========================================================================
// HTTP SERVER (Serves JOJO WARS HTML + /health probe for LAN/Electron)
// =========================================================================
const httpServer = http.createServer((req, res) => {
  try {
    const reqPath = (req.url || '/').split('?')[0];

    // CORS headers so Electron / itch.io / local file:// clients can probe & connect
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check used by the client to detect a live JOJO WARS server
    if (reqPath === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, game: 'jojo-wars', rooms: rooms.size }));
      return;
    }

    // Serve the single-file game HTML for root routes
    if (reqPath === '/' || reqPath === '/index.html' || reqPath === '/coin_rush_arena.html') {
      const htmlPath = findGameHtmlPath();
      if (!htmlPath) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('JOJO WARS HTML file not found. Place index.html or coin_rush_arena.html beside server.js.');
        return;
      }
      fs.readFile(htmlPath, (err, data) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Failed to read game file.');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    console.error('HTTP error:', err);
    if (!res.headersSent) {
      res.writeHead(500);
      res.end('Internal server error');
    }
  }
});

// =========================================================================
// SOCKET.IO REAL-TIME CLUB ROOM & GAME RELAY
// =========================================================================
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingInterval: 10000,
  pingTimeout: 20000,
});

io.on('connection', socket => {
  // 1. Create a new club room
  socket.on('room:create', (payload = {}, ack) => {
    try {
      leaveCurrentRoom(socket, io);
      const requested = sanitizeCode(payload.code);
      const code = requested && requested.length === 4 && !rooms.has(requested)
        ? requested
        : generateRoomCode();

      const room = {
        code,
        hostId: socket.id,
        inProgress: false,
        phase: 'lobby',
        config: {
          mapId: payload.config?.mapId || 'tinkerlab',
          mode: payload.config?.mode === 'timetrial' ? 'standard' : (payload.config?.mode || 'standard'),
          botCount: Math.max(0, Math.min(3, Number(payload.config?.botCount ?? 2))),
          botDiff: payload.config?.botDiff || 'normal',
          mutators: payload.config?.mutators || { lowGrav: false, meleeOnly: false, boltRush: false, instantSD: false },
        },
        members: [{
          id: socket.id,
          name: sanitizeName(payload.name),
          chassisId: payload.chassisId || 'classic',
          gear: payload.gear || { head: null, eyes: null, back: null },
          trailId: payload.trailId || 'none',
          koFxId: payload.koFxId || 'classic',
          shopReady: false,
        }],
      };

      rooms.set(code, room);
      socket.data.roomCode = code;
      socket.join(code);

      const snapshot = serializeRoom(room);
      if (typeof ack === 'function') ack({ ok: true, room: snapshot });
      io.to(code).emit('room:updated', snapshot);
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Could not create room.' });
    }
  });

  // 2. Join an existing club room by 4-letter code
  socket.on('room:join', (payload = {}, ack) => {
    try {
      const code = sanitizeCode(payload.code);
      const room = rooms.get(code);
      if (!room) {
        if (typeof ack === 'function') ack({ ok: false, error: `Room "${code}" not found.` });
        return;
      }
      if (room.inProgress) {
        if (typeof ack === 'function') ack({ ok: false, error: `Room "${code}" is already in a match.` });
        return;
      }
      if (room.members.length >= MAX_HUMANS_PER_ROOM) {
        if (typeof ack === 'function') ack({ ok: false, error: `Room "${code}" is full (4/4 pilots).` });
        return;
      }

      leaveCurrentRoom(socket, io);
      room.members.push({
        id: socket.id,
        name: sanitizeName(payload.name),
        chassisId: payload.chassisId || 'classic',
        gear: payload.gear || { head: null, eyes: null, back: null },
        trailId: payload.trailId || 'none',
        koFxId: payload.koFxId || 'classic',
        shopReady: false,
      });

      socket.data.roomCode = code;
      socket.join(code);

      const snapshot = serializeRoom(room);
      if (typeof ack === 'function') ack({ ok: true, room: snapshot });
      io.to(code).emit('room:updated', snapshot);
      socket.to(code).emit('room:playerJoined', { id: socket.id, name: sanitizeName(payload.name) });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Could not join room.' });
    }
  });

  // 3. Leave room cleanly
  socket.on('room:leave', () => leaveCurrentRoom(socket, io));

  // 4. Host updates lobby settings (map, mode, mutators, bot fill)
  socket.on('room:lobbyConfig', (cfg = {}) => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    room.config = {
      mapId: cfg.mapId || room.config.mapId,
      mode: cfg.mode === 'timetrial' ? 'standard' : (cfg.mode || room.config.mode),
      botCount: Math.max(0, Math.min(3, Number(cfg.botCount ?? room.config.botCount))),
      botDiff: cfg.botDiff || room.config.botDiff,
      mutators: cfg.mutators || room.config.mutators,
    };
    socket.to(room.code).emit('room:updated', serializeRoom(room));
  });

  // 5. Update pilot profile (name / Wardrobe cosmetics) while in lobby
  socket.on('room:updateProfile', (meta = {}) => {
    const room = getValidatedRoom(socket);
    if (!room) return;
    const m = room.members.find(x => x.id === socket.id);
    if (!m) return;
    if (meta.name) m.name = sanitizeName(meta.name);
    if (meta.chassisId) m.chassisId = meta.chassisId;
    if (meta.gear) m.gear = meta.gear;
    if (meta.trailId) m.trailId = meta.trailId;
    if (meta.koFxId) m.koFxId = meta.koFxId;
    io.to(room.code).emit('room:updated', serializeRoom(room));
  });

  // 6. Host starts the match (assigns deterministic spawn slots)
  socket.on('room:startMatch', (payload = {}) => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;

    room.inProgress = true;
    room.phase = 'race';
    room.members.forEach(m => { m.shopReady = false; });

    const roster = room.members.map((m, idx) => ({
      id: m.id,
      name: m.name,
      chassisId: m.chassisId,
      gear: m.gear,
      trailId: m.trailId,
      koFxId: m.koFxId,
      idx,
    }));

    // Fill remaining slots with bots up to requested count (total max 4 fighters)
    const botSlots = Math.max(0, Math.min(Number(payload.botCount ?? room.config.botCount), MAX_HUMANS_PER_ROOM - roster.length));
    const botNames = ['Byte-Jojo', 'Solder-Cat', 'Volt-Jojo', 'Gear-Bot'];
    const bots = Array.from({ length: botSlots }, (_, i) => ({
      id: `bot_${i}`,
      name: botNames[i % botNames.length],
      idx: roster.length + i,
    }));

    const startMsg = {
      isNextTourneyRound: !!payload.isNextTourneyRound,
      tourneyRound: Number(payload.tourneyRound) || 1,
      mapId: payload.mapId || room.config.mapId,
      mode: payload.mode === 'timetrial' ? 'standard' : (payload.mode || room.config.mode),
      botDiff: payload.botDiff || room.config.botDiff,
      mutators: payload.mutators || room.config.mutators,
      roster,
      bots,
      hostId: room.hostId,
    };

    io.to(room.code).emit('room:startMatch', startMsg);
  });

  // 7. Live state sync (volatile so weak Wi-Fi never creates backlog lag)
  socket.on('player:state', snap => {
    const room = getValidatedRoom(socket);
    if (!room || !snap) return;
    socket.to(room.code).volatile.emit('player:state', { ...snap, id: socket.id });
  });

  socket.on('bots:state', list => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !Array.isArray(list)) return;
    socket.to(room.code).volatile.emit('bots:state', list);
  });

  // 8. Stage 1 Race finish & transition to Shop
  socket.on('race:finished', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    io.to(room.code).emit('race:finished', { ...data, id: socket.id });
  });

  socket.on('room:enterShop', payload => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    room.phase = 'shop';
    room.members.forEach(m => { m.shopReady = false; });
    io.to(room.code).emit('room:enterShop', payload || {});
  });

  // 9. Shop loadout sync & Ready-Up check
  socket.on('shop:updateLoadout', loadout => {
    const room = getValidatedRoom(socket);
    if (!room || !loadout) return;
    socket.to(room.code).emit('shop:updateLoadout', { ...loadout, id: socket.id });
  });

  socket.on('shop:ready', () => {
    const room = getValidatedRoom(socket);
    if (!room) return;
    const m = room.members.find(x => x.id === socket.id);
    if (m) m.shopReady = true;
    const readyIds = room.members.filter(x => x.shopReady).map(x => x.id);
    io.to(room.code).emit('room:shopReadyState', { readyIds, total: room.members.length });
    if (room.members.every(x => x.shopReady)) {
      io.to(room.code).emit('room:allReady');
    }
  });

  socket.on('room:enterArena', () => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    room.phase = 'arena';
    io.to(room.code).emit('room:enterArena');
  });

  // 10. Stage 2 Arena Combat, Map Mechanics & Co-op Boss Raid Sync
  socket.on('arena:attack', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:attack', data);
  });

  socket.on('arena:gadget', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:gadget', data);
  });

  socket.on('arena:hit', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:hit', data);
  });

  socket.on('arena:ko', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:ko', data);
  });

  socket.on('arena:deflect', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:deflect', data);
  });

  socket.on('arena:barrelHit', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:barrelHit', data);
  });

  socket.on('arena:barrelDrop', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !data) return;
    socket.to(room.code).emit('arena:barrelDrop', data);
  });

  socket.on('arena:toolbox', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !data) return;
    socket.to(room.code).emit('arena:toolbox', data);
  });

  socket.on('arena:toolboxPickup', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('arena:toolboxPickup', data);
  });

  socket.on('arena:wind', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !data) return;
    socket.to(room.code).emit('arena:wind', data);
  });

  socket.on('arena:suddenDeath', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    socket.to(room.code).emit('arena:suddenDeath', data || {});
  });

  socket.on('arena:sdHazard', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !data) return;
    socket.to(room.code).emit('arena:sdHazard', data);
  });

  // Co-op Boss Raid Sync (Host runs Boss AI; Guests forward their damage)
  socket.on('boss:state', snap => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !snap) return;
    socket.to(room.code).volatile.emit('boss:state', snap);
  });

  socket.on('boss:damage', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    if (room.hostId !== socket.id) {
      io.to(room.hostId).emit('boss:damage', { ...data, attackerId: socket.id });
    }
  });

  socket.on('boss:event', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id || !data) return;
    socket.to(room.code).emit('boss:event', data);
  });

  socket.on('boss:defeated', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    room.phase = 'results';
    room.inProgress = false;
    socket.to(room.code).emit('boss:defeated', data || {});
  });

  // Round Victory & Return to Lobby
  socket.on('room:arenaWinner', data => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    room.phase = 'results';
    room.inProgress = false;
    socket.to(room.code).emit('room:arenaWinner', data || {});
  });

  socket.on('room:returnLobby', () => {
    const room = getValidatedRoom(socket);
    if (!room || room.hostId !== socket.id) return;
    room.inProgress = false;
    room.phase = 'lobby';
    room.members.forEach(m => { m.shopReady = false; });
    io.to(room.code).emit('room:returnLobby', serializeRoom(room));
  });

  // Emotes & Spectator Cheers
  socket.on('player:emote', data => {
    const room = getValidatedRoom(socket);
    if (!room || !data) return;
    socket.to(room.code).emit('player:emote', { id: socket.id, text: String(data.text || '').slice(0, 12) });
  });

  // Disconnect cleanup
  socket.on('disconnect', () => {
    leaveCurrentRoom(socket, io);
  });
});

// Graceful shutdown
function shutdown() {
  io.close();
  httpServer.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Bind publicly (0.0.0.0) on Render's PORT or default 3000 for LAN club play
httpServer.listen(PORT, '0.0.0.0', () => {
  const lanUrls = getLanAddresses();
  console.log('');
  console.log('=======================================================');
  console.log('  JOJO WARS — Club Multiplayer Server Running!');
  console.log('=======================================================');
  console.log(`  Local (this laptop):  http://localhost:${PORT}`);
  if (lanUrls.length > 0) {
    lanUrls.forEach(url => console.log(`  Club Wi-Fi / LAN:     ${url}`));
  } else {
    console.log('  Club Wi-Fi / LAN:     (Connect to Wi-Fi to get a LAN IP)');
  }
  console.log(`  Serving game file:    ${findGameHtmlPath() || 'NOT FOUND'}`);
  console.log('=======================================================');
  console.log('');
});