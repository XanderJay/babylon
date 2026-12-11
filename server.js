import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*' },
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

app.use(express.static(path.join(__dirname, 'dist')));

const players = new Map();

const AVATAR_PALETTE = [
  0x4ecdc4, 0xff6b6b, 0xffe66d, 0x1a535c,
  0xf7b801, 0x7209b7, 0x3a86ff, 0xfb5607,
];

const SERVER_COLLIDERS = [
  { minX: 23.5, maxX: 32.5, minZ: -13.5, maxZ: -6.5 },
  { minX: 23.0, maxX: 33.0, minZ: 26.0, maxZ: 34.0 },
  { minX: -7.5, maxX: 7.5, minZ: -7.5, maxZ: 7.5 },
  ...[
    [-10, 8], [8, 8], [-10, -10], [8, -10],
    [-12, 26], [8, 26], [-12, -36], [8, -36],
    [-36, -10], [-36, 8], [-36, 26], [28, 2],
    [40, 2], [40, 28], [-42, -36], [38, -36],
  ].map(([tx, tz]) => ({
    minX: tx - 0.35,
    maxX: tx + 0.35,
    minZ: tz - 0.35,
    maxZ: tz + 0.35,
  })),
  { minX: -62, maxX: 62, minZ: -62, maxZ: -58 },
  { minX: -62, maxX: 62, minZ: 58, maxZ: 62 },
  { minX: -62, maxX: -58, minZ: -62, maxZ: 62 },
  { minX: 58, maxX: 62, minZ: -62, maxZ: 62 },
];

const ZOMBIE_RADIUS = 0.48;

function circleIntersectsBox(cx, cz, radius, box) {
  const closestX = Math.max(box.minX, Math.min(cx, box.maxX));
  const closestZ = Math.max(box.minZ, Math.min(cz, box.maxZ));
  const dx = cx - closestX;
  const dz = cz - closestZ;
  return dx * dx + dz * dz < radius * radius;
}

function isZombieBlocked(x, z, radius = ZOMBIE_RADIUS) {
  for (let i = 0; i < SERVER_COLLIDERS.length; i++) {
    if (circleIntersectsBox(x, z, radius, SERVER_COLLIDERS[i])) {
      return true;
    }
  }
  return false;
}

function moveZombieSliding(z, dx, dz, radius = ZOMBIE_RADIUS) {
  let moved = false;

  const nextX = z.x + dx;
  if (!isZombieBlocked(nextX, z.z, radius)) {
    z.x = nextX;
    moved = true;
  }

  const nextZ = z.z + dz;
  if (!isZombieBlocked(z.x, nextZ, radius)) {
    z.z = nextZ;
    moved = true;
  }

  if (!moved && (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4)) {
    const step = Math.hypot(dx, dz);
    const tangents = [
      [-dz, dx],
      [dz, -dx],
    ];
    for (const [tx, tz] of tangents) {
      const len = Math.hypot(tx, tz) || 1;
      const sx = z.x + (tx / len) * step;
      const sz = z.z + (tz / len) * step;
      if (!isZombieBlocked(sx, sz, radius)) {
        z.x = sx;
        z.z = sz;
        moved = true;
        break;
      }
    }
  }

  return moved;
}

const ZOMBIE_SPAWNS = [
  { x: -16, z: 16 },
  { x: 18, z: 14 },
  { x: 22, z: -18 },
  { x: -24, z: -15 },
  { x: 0, z: 28 },
  { x: -32, z: 4 },
];

const zombies = ZOMBIE_SPAWNS.map((sp, idx) => ({
  id: `zombie_${idx + 1}`,
  name: `Zombie #${idx + 1}`,
  x: sp.x,
  z: sp.z,
  spawnX: sp.x,
  spawnZ: sp.z,
  rotationY: 0,
  hp: 60,
  maxHp: 60,
  isMoving: false,
  speed: 2.45 + (idx % 3) * 0.25,
  attackCooldown: 0,
}));

function getRandomSpawn() {
  const spots = [
    { x: 0, z: 2 },
    { x: 24, z: 4 },
    { x: -24, z: 4 },
    { x: 4, z: 24 },
  ];
  const base = spots[Math.floor(Math.random() * spots.length)];
  return {
    x: base.x + (Math.random() - 0.5) * 3,
    y: 0,
    z: base.z + (Math.random() - 0.5) * 3,
  };
}

function clampWorld(val, min = -56, max = 56) {
  return Math.max(min, Math.min(max, val));
}

function damageZombie(z, dmg) {
  z.hp -= dmg;
  if (z.hp <= 0) {
    z.hp = z.maxHp;
    z.x = z.spawnX;
    z.z = z.spawnZ;
    z.isMoving = false;
    io.emit('zombieRespawned', {
      id: z.id,
      x: z.x,
      z: z.z,
      hp: z.hp,
    });
  } else {
    io.emit('zombieDamaged', {
      id: z.id,
      hp: z.hp,
    });
  }
}

function damagePlayer(target, dmg) {
  target.hp = Math.max(0, target.hp - dmg);
  if (target.hp <= 0) {
    const resp = getRandomSpawn();
    target.hp = target.maxHp;
    target.x = resp.x;
    target.z = resp.z;
    io.emit('playerRespawned', {
      id: target.id,
      x: target.x,
      z: target.z,
      hp: target.hp,
    });
  } else {
    io.emit('playerDamaged', {
      id: target.id,
      hp: target.hp,
    });
  }
}

io.on('connection', (socket) => {
  const spawn = getRandomSpawn();
  const shortId = socket.id.slice(0, 4).toUpperCase();
  const color = AVATAR_PALETTE[Math.floor(Math.random() * AVATAR_PALETTE.length)];

  const playerState = {
    id: socket.id,
    name: `Sim_${shortId}`,
    x: spawn.x,
    y: spawn.y,
    z: spawn.z,
    rotationY: 0,
    isMoving: false,
    inCar: false,
    hp: 100,
    maxHp: 100,
    color,
    avatarSkin: 'default',
    carSkin: 'default',
  };

  players.set(socket.id, playerState);

  socket.emit('init', {
    id: socket.id,
    players: Object.fromEntries(players),
    zombies,
  });

  socket.broadcast.emit('playerJoined', playerState);

  socket.on('move', (data) => {
    const p = players.get(socket.id);
    if (!p) return;

    if (typeof data.x === 'number' && Number.isFinite(data.x)) p.x = clampWorld(data.x);
    if (typeof data.z === 'number' && Number.isFinite(data.z)) p.z = clampWorld(data.z);
    if (typeof data.rotationY === 'number' && Number.isFinite(data.rotationY)) {
      p.rotationY = data.rotationY;
    }
    p.isMoving = Boolean(data.isMoving);
    p.inCar = Boolean(data.inCar);

    socket.broadcast.emit('playerMoved', {
      id: socket.id,
      x: p.x,
      z: p.z,
      rotationY: p.rotationY,
      isMoving: p.isMoving,
      inCar: p.inCar,
    });
  });

  socket.on('changeSkin', ({ category, skinId }) => {
    const p = players.get(socket.id);
    if (!p || typeof skinId !== 'string') return;

    const cleanId = skinId.slice(0, 80);
    if (category === 'avatar') p.avatarSkin = cleanId;
    else if (category === 'car') p.carSkin = cleanId;
    else return;

    socket.broadcast.emit('playerSkinChanged', {
      id: socket.id,
      category,
      skinId: cleanId,
    });
  });

  socket.on('shoot', (data) => {
    if (!players.has(socket.id)) return;
    if (
      typeof data.x !== 'number' ||
      typeof data.z !== 'number' ||
      typeof data.dirX !== 'number' ||
      typeof data.dirZ !== 'number'
    ) {
      return;
    }
    socket.broadcast.emit('playerShot', {
      id: socket.id,
      x: data.x,
      z: data.z,
      dirX: data.dirX,
      dirZ: data.dirZ,
    });
  });

  socket.on('hitZombie', ({ zombieId, damage = 20 }) => {
    const z = zombies.find((item) => item.id === zombieId);
    if (!z) return;
    const dmg = Math.max(5, Math.min(80, Number(damage) || 20));
    damageZombie(z, dmg);
  });

  socket.on('runOverZombie', ({ zombieId, speed = 8 }) => {
    const z = zombies.find((item) => item.id === zombieId);
    if (!z) return;
    const spd = Math.max(0, Math.min(25, Number(speed) || 8));
    const dmg = Math.max(20, Math.round(spd * 4.5));
    damageZombie(z, dmg);
  });

  socket.on('hitPlayer', ({ targetId, damage = 15 }) => {
    const target = players.get(targetId);
    if (!target) return;
    const dmg = Math.max(1, Math.min(40, Number(damage) || 15));
    damagePlayer(target, dmg);
  });

  socket.on('runOverPlayer', ({ targetId, speed = 8 }) => {
    const target = players.get(targetId);
    if (!target || target.id === socket.id) return;
    const spd = Math.max(0, Math.min(25, Number(speed) || 8));
    const dmg = Math.max(15, Math.round(spd * 3.5));
    damagePlayer(target, dmg);
  });

  socket.on('chatMessage', (rawText) => {
    const p = players.get(socket.id);
    if (!p || typeof rawText !== 'string') return;
    const text = rawText.trim().slice(0, 140);
    if (!text) return;
    io.emit('chatMessage', {
      id: socket.id,
      name: p.name,
      color: p.color,
      text,
      timestamp: Date.now(),
    });
  });

  socket.on('disconnect', () => {
    players.delete(socket.id);
    io.emit('playerLeft', socket.id);
  });
});

const TICK_MS = 50;
setInterval(() => {
  const dt = TICK_MS / 1000;
  const activePlayers = Array.from(players.values());

  for (const z of zombies) {
    z.attackCooldown = Math.max(0, z.attackCooldown - dt);
    z.isMoving = false;

    if (activePlayers.length === 0) continue;

    let nearest = null;
    let bestDist = Infinity;
    for (const p of activePlayers) {
      const dist = Math.hypot(p.x - z.x, p.z - z.z);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = p;
      }
    }

    if (nearest && bestDist < 28) {
      const dx = nearest.x - z.x;
      const dz = nearest.z - z.z;
      const len = Math.hypot(dx, dz);

      if (len > 0.9) {
        const nx = dx / len;
        const nz = dz / len;
        const stepX = nx * z.speed * dt;
        const stepZ = nz * z.speed * dt;
        const prevX = z.x;
        const prevZ = z.z;

        const moved = moveZombieSliding(z, stepX, stepZ, ZOMBIE_RADIUS);
        z.x = clampWorld(z.x);
        z.z = clampWorld(z.z);

        const actualDx = z.x - prevX;
        const actualDz = z.z - prevZ;
        if (moved && Math.hypot(actualDx, actualDz) > 1e-4) {
          z.rotationY = Math.atan2(actualDx, actualDz);
          z.isMoving = true;
        }
      }

      if (!nearest.inCar && bestDist < 1.25 && z.attackCooldown <= 0) {
        z.attackCooldown = 1.6;
        damagePlayer(nearest, 10);
      }
    }
  }

  if (activePlayers.length > 0) {
    io.emit(
      'zombiesSync',
      zombies.map((z) => ({
        id: z.id,
        x: Number(z.x.toFixed(3)),
        z: Number(z.z.toFixed(3)),
        rotationY: Number(z.rotationY.toFixed(3)),
        isMoving: z.isMoving,
        hp: z.hp,
      }))
    );
  }
}, TICK_MS);

httpServer.listen(PORT, HOST, () => {
  console.log(`Server running on http://${HOST}:${PORT}`);
});