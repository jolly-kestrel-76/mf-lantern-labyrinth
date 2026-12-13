// Lantern Labyrinth — carry a lantern through a hedge maze at dusk.
// Gather every moon shard to unlock the gate; your map fills in as you walk.
import { DIRS, DIR_BY_NAME, buildLevel, levelSpec, findPath, bfs, canMove, idx, hashSeed, makeRng } from './maze.js';
import { SoundBank } from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const sound = new SoundBank();
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
const FROZEN_T = 2.35;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
function fmtTime(sec) {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60), d = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${d}`;
}
function cellHash(x, y, salt = 0) {
  let h = (x * 374761393 + y * 668265263 + salt * 974634211) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function announce(msg) { statusEl.textContent = msg; }

const state = {
  mode: 'title', // title | playing | paused | help | complete | finished
  helpFrom: 'title',
  level: 1,
  baseSeed: params.get('seed') ? hashSeed(params.get('seed')) : (Math.random() * 1e9) | 0,
  seedLabel: params.get('seed') || '',
  data: null, explored: null, trail: [], trailSet: new Set(),
  cx: 0, cy: 0, px: 0, py: 0, facing: 1, moving: null, pathQueue: [],
  held: [], steps: 0, elapsed: 0, started: false,
  shardsGot: 0, unlocked: false, message: '', messageUntil: 0,
  particles: [], buttons: [], mouse: { x: -99, y: -99, cell: null },
  totalTime: 0, totalSteps: 0, stars: 0, shake: 0, lastTick: performance.now(),
  layout: null, hoverPath: null, compass: null,
};
if (!state.seedLabel) state.seedLabel = String(state.baseSeed % 100000);

function levelSeed(level) { return hashSeed(`${state.baseSeed}:${level}`); }

function loadLevel(level, { keepTotals = true } = {}) {
  const spec = levelSpec(level);
  state.level = level;
  state.spec = spec;
  state.data = buildLevel(spec.cols, spec.rows, levelSeed(level), spec.shards);
  state.explored = new Uint8Array(spec.cols * spec.rows);
  state.cx = state.data.start.x; state.cy = state.data.start.y;
  state.px = state.cx; state.py = state.cy;
  state.moving = null; state.pathQueue = []; state.held = [];
  state.steps = 0; state.elapsed = 0; state.started = false;
  state.shardsGot = 0; state.unlocked = false;
  state.trail = [{ x: state.cx, y: state.cy }];
  state.trailSet = new Set([idx(spec.cols, state.cx, state.cy)]);
  state.particles = [];
  if (!keepTotals) { state.totalTime = 0; state.totalSteps = 0; }
  reveal(state.cx, state.cy);
  updateCompass();
  setMessage(`Level ${level} — ${spec.name}. Find ${spec.shards} moon shards.`, 4);
  announce(`Level ${level}, ${spec.name}. Find ${spec.shards} moon shards, then reach the gate.`);
}

function reveal(cx, cy, radius = 4.3) {
  const { cols, rows } = state.spec;
  for (let y = Math.max(0, cy - 5); y <= Math.min(rows - 1, cy + 5); y++)
    for (let x = Math.max(0, cx - 5); x <= Math.min(cols - 1, cx + 5); x++)
      if (Math.hypot(x - cx, y - cy) <= radius) state.explored[idx(cols, x, y)] = 1;
}
function exploredPct() {
  let n = 0; for (const v of state.explored) n += v;
  return Math.round((n / state.explored.length) * 100);
}
function setMessage(msg, secs = 3) {
  state.message = msg;
  state.messageUntil = now() + secs;
}
function now() { return SHOT ? FROZEN_T : performance.now() / 1000; }

function updateCompass() {
  const { maze, exit, shards } = state.data;
  const targets = state.unlocked
    ? [{ x: exit.x, y: exit.y, label: 'the open gate' }]
    : shards.filter((s) => !s.taken).map((s) => ({ ...s, label: 'a moon shard' }));
  if (!targets.length) { state.compass = null; return; }
  const dist = bfs(maze, state.cx, state.cy).dist;
  let best = null;
  for (const t of targets) {
    const d = dist[idx(maze.cols, t.x, t.y)];
    if (!best || d < best.d) best = { ...t, d };
  }
  state.compass = best;
}

function bestKey() { return `lantern-labyrinth-best-${state.level}`; }
function bestTime() {
  try { const v = Number(localStorage.getItem(bestKey())); return v > 0 ? v : null; } catch { return null; }
}
function saveBest() {
  try {
    const prev = bestTime();
    if (!prev || state.elapsed < prev) localStorage.setItem(bestKey(), String(state.elapsed));
  } catch { /* private mode: best times simply do not persist */ }
}

// ---------- movement ----------
function tryStep(dir) {
  if (state.moving) return false;
  const { maze } = state.data;
  if (!canMove(maze, state.cx, state.cy, dir)) {
    if (!state.bumpAt || now() - state.bumpAt > 0.35) { sound.bump(); state.bumpAt = now(); state.shake = Math.max(state.shake, 0.12); }
    return false;
  }
  state.moving = {
    fromX: state.cx, fromY: state.cy,
    toX: state.cx + dir.dx, toY: state.cy + dir.dy, t: 0,
  };
  if (dir.dx) state.facing = dir.dx;
  state.started = true;
  return true;
}

function arrive() {
  state.cx = state.moving.toX; state.cy = state.moving.toY;
  state.px = state.cx; state.py = state.cy;
  state.moving = null;
  state.steps++;
  sound.step();
  reveal(state.cx, state.cy);
  const key = idx(state.spec.cols, state.cx, state.cy);
  if (!state.trailSet.has(key)) { state.trailSet.add(key); state.trail.push({ x: state.cx, y: state.cy }); }

  const { exit, shards } = state.data;
  for (const s of shards) {
    if (!s.taken && s.x === state.cx && s.y === state.cy) {
      s.taken = true; state.shardsGot++;
      sound.shard(state.shardsGot - 1);
      burst(s.x, s.y, '#ffe9a8', 26);
      if (state.shardsGot >= shards.length) {
        state.unlocked = true; sound.unlock();
        burst(exit.x, exit.y, '#9ff5d2', 40);
        setMessage('Every shard gathered — the gate is open. Follow the green glow!', 4.5);
        announce('All moon shards gathered. The exit gate is open.');
      } else {
        setMessage(`Moon shard ${state.shardsGot} of ${shards.length}. ${shards.length - state.shardsGot} still glimmer in the dark.`, 3.5);
        announce(`Moon shard ${state.shardsGot} of ${shards.length} collected.`);
      }
    }
  }
  if (state.cx === exit.x && state.cy === exit.y) {
    if (state.unlocked) return completeLevel();
    sound.locked(); state.shake = 0.3;
    setMessage(`The gate is chained. It needs ${shards.length - state.shardsGot} more moon shard${shards.length - state.shardsGot === 1 ? '' : 's'}.`, 3.5);
    announce('The gate is locked. More moon shards are needed.');
  }
  updateCompass();
}

function completeLevel() {
  sound.win();
  burst(state.cx, state.cy, '#ffe9a8', 60);
  burst(state.cx, state.cy, '#9ff5d2', 40);
  const par = state.data.parSteps;
  state.stars = state.steps <= par * 1.3 ? 3 : state.steps <= par * 1.9 ? 2 : 1;
  state.totalTime += state.elapsed;
  state.totalSteps += state.steps;
  saveBest();
  state.mode = state.level >= 5 && !state.endless ? 'finished' : 'complete';
  announce(`Level complete in ${fmtTime(state.elapsed)} with ${state.steps} steps. ${state.stars} stars.`);
}

function burst(cx, cy, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = 0.6 + Math.random() * 2.2;
    state.particles.push({
      x: cx + 0.5, y: cy + 0.5, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 0.8,
      life: 0, max: 0.7 + Math.random() * 0.8, color, r: 1.5 + Math.random() * 2.5,
    });
  }
}

function update(dt) {
  if (state.mode !== 'playing') return;
  if (state.started) state.elapsed += dt;
  state.shake = Math.max(0, state.shake - dt);
  const speed = 6.4; // cells per second
  if (!state.moving) {
    if (state.pathQueue.length) {
      const next = state.pathQueue[0];
      const dir = DIRS.find((d) => state.cx + d.dx === next.x && state.cy + d.dy === next.y);
      if (dir && tryStep(dir)) state.pathQueue.shift();
      else state.pathQueue = [];
    } else if (state.held.length) {
      tryStep(DIR_BY_NAME[state.held[state.held.length - 1]]);
    }
  }
  if (state.moving) {
    state.moving.t += dt * speed;
    const t = Math.min(1, state.moving.t);
    const e = t * t * (3 - 2 * t) * 0.25 + t * 0.75; // gentle ease, mostly linear
    state.px = lerp(state.moving.fromX, state.moving.toX, e);
    state.py = lerp(state.moving.fromY, state.moving.toY, e);
    if (t >= 1) arrive();
  }
  for (const p of state.particles) {
    p.life += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 2.4 * dt; p.vx *= 0.96;
  }
  state.particles = state.particles.filter((p) => p.life < p.max);
}

// ---------- layout ----------
function computeLayout(W, H) {
  const panelW = W > 980 ? 302 : W > 760 ? 248 : 0;
  const topH = 62;
  const area = { x: 14, y: topH + 10, w: W - panelW - 28, h: H - topH - 24 };
  const { cols, rows } = state.spec;
  const cell = Math.floor(Math.min(area.w / cols, area.h / rows));
  const mw = cell * cols, mh = cell * rows;
  return {
    W, H, panelW, topH, cell,
    mazeX: area.x + (area.w - mw) / 2, mazeY: area.y + (area.h - mh) / 2,
    mazeW: mw, mazeH: mh,
    panelX: W - panelW - 14,
  };
}
const cellCenter = (L, x, y) => [L.mazeX + (x + 0.5) * L.cell, L.mazeY + (y + 0.5) * L.cell];

function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.floor(innerWidth * dpr);
  canvas.height = Math.floor(innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);

// ---------- drawing helpers ----------
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function panel(x, y, w, h, fill = 'rgba(13,20,38,0.88)') {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
  roundRect(x, y, w, h, 14); ctx.fillStyle = fill; ctx.fill();
  ctx.restore();
  roundRect(x, y, w, h, 14);
  ctx.strokeStyle = 'rgba(255,233,168,0.22)'; ctx.lineWidth = 1; ctx.stroke();
}
function text(str, x, y, { size = 14, color = '#e8ecf7', weight = 600, align = 'left', font = '' } = {}) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${font || "'Segoe UI', system-ui, -apple-system, sans-serif"}`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}
function button(id, label, x, y, w, h, { primary = false, size = 15 } = {}) {
  const hover = state.mouse.x >= x && state.mouse.x <= x + w && state.mouse.y >= y && state.mouse.y <= y + h;
  roundRect(x, y, w, h, 10);
  ctx.fillStyle = primary ? (hover ? '#ffd97a' : '#f5c95c') : (hover ? 'rgba(255,233,168,0.20)' : 'rgba(255,255,255,0.07)');
  ctx.fill();
  ctx.strokeStyle = primary ? '#ffe9a8' : 'rgba(255,233,168,0.35)'; ctx.lineWidth = 1; ctx.stroke();
  text(label, x + w / 2, y + h / 2 + 1, { size, align: 'center', weight: 700, color: primary ? '#3a2a08' : '#f3e9c8' });
  state.buttons.push({ id, x, y, w, h });
}
function crescent(x, y, r, color, rot = -0.5) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
  ctx.beginPath(); ctx.arc(0, 0, r, Math.PI * 0.32, Math.PI * 1.68);
  ctx.arc(r * 0.42, 0, r * 0.8, Math.PI * 1.55, Math.PI * 0.45, true);
  ctx.closePath(); ctx.fillStyle = color; ctx.fill();
  ctx.restore();
}
function brightness(x, y) {
  // 1 in the lantern light, ~0.55 explored-but-dim, ~0.16 unexplored silhouette
  const d = Math.hypot(x - state.px, y - state.py);
  const lit = clamp(1.15 - d / 4.6, 0, 1);
  const explored = state.explored[idx(state.spec.cols, x, y)] ? 0.52 : 0.15;
  return Math.max(explored, lit);
}

// ---------- scene ----------
function drawBackground(L, t) {
  const g = ctx.createLinearGradient(0, 0, 0, L.H);
  g.addColorStop(0, '#0b1226'); g.addColorStop(0.55, '#101c33'); g.addColorStop(1, '#0d1f26');
  ctx.fillStyle = g; ctx.fillRect(0, 0, L.W, L.H);
  // stars
  for (let i = 0; i < 130; i++) {
    const x = cellHash(i, 7) * L.W, y = cellHash(i, 13) * L.H * 0.7;
    const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.7 + i));
    ctx.fillStyle = `rgba(220,230,255,${0.5 * tw})`;
    ctx.fillRect(x, y, cellHash(i, 3) > 0.9 ? 2 : 1.3, cellHash(i, 3) > 0.9 ? 2 : 1.3);
  }
}

function drawMaze(L, t) {
  const { cols, rows } = state.spec;
  const { maze, start, exit, shards } = state.data;
  const c = L.cell;
  ctx.save();
  if (state.shake > 0) ctx.translate((Math.random() - 0.5) * state.shake * 14, (Math.random() - 0.5) * state.shake * 14);

  // garden bed under the maze
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 8;
  roundRect(L.mazeX - 12, L.mazeY - 12, L.mazeW + 24, L.mazeH + 24, 18);
  ctx.fillStyle = '#12241c'; ctx.fill();
  ctx.restore();
  roundRect(L.mazeX - 12, L.mazeY - 12, L.mazeW + 24, L.mazeH + 24, 18);
  ctx.strokeStyle = 'rgba(159,245,210,0.18)'; ctx.stroke();

  // floor tiles: moonlit stone paths
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const b = brightness(x, y);
    const checker = (x + y) % 2 === 0;
    const base = checker ? [52, 66, 58] : [45, 59, 52];
    const warm = clamp(1 - Math.hypot(x - state.px, y - state.py) / 4.6, 0, 1);
    const r = Math.round(lerp(16, base[0] + warm * 55, b));
    const gg = Math.round(lerp(24, base[1] + warm * 34, b));
    const bb = Math.round(lerp(30, base[2], b));
    ctx.fillStyle = `rgb(${r},${gg},${bb})`;
    ctx.fillRect(L.mazeX + x * c, L.mazeY + y * c, c + 0.5, c + 0.5);
    if (b > 0.4) { // stone speckles + occasional tiny flower
      ctx.fillStyle = `rgba(230,240,220,${0.10 * b})`;
      ctx.beginPath();
      ctx.arc(L.mazeX + (x + 0.25 + cellHash(x, y, 1) * 0.5) * c, L.mazeY + (y + 0.25 + cellHash(x, y, 2) * 0.5) * c, Math.max(1, c * 0.035), 0, 7);
      ctx.fill();
      if (cellHash(x, y, 5) > 0.93) {
        ctx.fillStyle = `rgba(255,183,213,${0.75 * b})`;
        const fx = L.mazeX + (x + 0.3 + cellHash(x, y, 6) * 0.4) * c, fy = L.mazeY + (y + 0.3 + cellHash(x, y, 7) * 0.4) * c;
        for (let p = 0; p < 5; p++) { ctx.beginPath(); ctx.arc(fx + Math.cos(p * 1.257) * c * 0.07, fy + Math.sin(p * 1.257) * c * 0.07, c * 0.055, 0, 7); ctx.fill(); }
      }
    }
  }

  // hover path preview (mouse)
  if (state.mode === 'playing' && state.hoverPath && state.hoverPath.length) {
    ctx.fillStyle = 'rgba(255,233,168,0.85)';
    for (const cell of state.hoverPath) {
      const [hx, hy] = cellCenter(L, cell.x, cell.y);
      ctx.beginPath(); ctx.arc(hx, hy, Math.max(2, c * 0.09), 0, 7); ctx.fill();
    }
    const last = state.hoverPath[state.hoverPath.length - 1];
    const [lx, ly] = cellCenter(L, last.x, last.y);
    ctx.strokeStyle = 'rgba(255,233,168,0.9)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(lx, ly, c * 0.34, 0, 7); ctx.stroke();
  }

  // breadcrumbs of where you have walked
  ctx.fillStyle = 'rgba(255,217,122,0.5)';
  for (const cell of state.trail) {
    if (cell.x === state.cx && cell.y === state.cy) continue;
    const [bx, by] = cellCenter(L, cell.x, cell.y);
    ctx.beginPath(); ctx.arc(bx, by, Math.max(1.4, c * 0.055), 0, 7); ctx.fill();
  }

  // hedge walls
  const wallSeg = (x1, y1, x2, y2, b, seedKey) => {
    const wdt = Math.max(5, c * 0.34);
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(6,14,10,${0.55 * b + 0.2})`; ctx.lineWidth = wdt + 3;
    ctx.beginPath(); ctx.moveTo(x1, y1 + 3); ctx.lineTo(x2, y2 + 3); ctx.stroke();
    const gr = Math.round(lerp(18, 38, b)), gg2 = Math.round(lerp(34, 92, b)), gb = Math.round(lerp(28, 58, b));
    ctx.strokeStyle = `rgb(${gr},${gg2},${gb})`; ctx.lineWidth = wdt;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    // sunlit leafy top edge
    ctx.strokeStyle = `rgba(${Math.round(lerp(40, 126, b))},${Math.round(lerp(70, 184, b))},${Math.round(lerp(52, 110, b))},0.9)`;
    ctx.lineWidth = Math.max(2, wdt * 0.38);
    ctx.beginPath(); ctx.moveTo(x1, y1 - wdt * 0.22); ctx.lineTo(x2, y2 - wdt * 0.22); ctx.stroke();
    // leaf blobs
    const n = 3;
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n + (cellHash(seedKey, i, 9) - 0.5) * 0.16;
      const lx = lerp(x1, x2, f), ly = lerp(y1, y2, f) - wdt * 0.18;
      ctx.fillStyle = `rgba(${Math.round(lerp(30, 96, b))},${Math.round(lerp(58, 160, b))},${Math.round(lerp(42, 92, b))},0.95)`;
      ctx.beginPath(); ctx.arc(lx, ly, wdt * (0.3 + cellHash(seedKey, i, 4) * 0.16), 0, 7); ctx.fill();
    }
  };
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const w = maze.walls[idx(cols, x, y)];
    const b = brightness(x, y);
    const x0 = L.mazeX + x * c, y0 = L.mazeY + y * c;
    if (w & 1) wallSeg(x0, y0, x0 + c, y0, Math.max(b, y > 0 ? brightness(x, y - 1) : b), x * 31 + y * 7);
    if (w & 8) wallSeg(x0, y0, x0, y0 + c, Math.max(b, x > 0 ? brightness(x - 1, y) : b), x * 17 + y * 41);
    if (y === rows - 1 && (w & 4)) wallSeg(x0, y0 + c, x0 + c, y0 + c, b, x * 13 + 99);
    if (x === cols - 1 && (w & 2)) wallSeg(x0 + c, y0, x0 + c, y0 + c, b, y * 19 + 55);
  }

  // start marker: a little stone ring
  {
    const [sx, sy] = cellCenter(L, start.x, start.y);
    ctx.strokeStyle = 'rgba(200,220,255,0.55)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(sx, sy, c * 0.3, 0, 7); ctx.stroke();
    ctx.fillStyle = 'rgba(10,16,32,0.85)';
    const pillX = clamp(sx - c * 0.42, L.mazeX + 2, L.mazeX + L.mazeW - c * 0.84 - 2);
    roundRect(pillX, sy - c * 0.62, c * 0.84, c * 0.3, 5); ctx.fill();
    text('START', pillX + c * 0.42, sy - c * 0.46, { size: Math.max(8, c * 0.24), align: 'center', color: '#c8dcff', weight: 800 });
  }

  drawExit(L, t, exit);
  for (const s of shards) if (!s.taken) drawShard(L, t, s);

  drawPlayer(L, t);

  // particles
  for (const p of state.particles) {
    ctx.globalAlpha = clamp(1 - p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(L.mazeX + p.x * c, L.mazeY + p.y * c, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // fireflies drifting over the hedge
  for (let i = 0; i < 26; i++) {
    const fx = L.mazeX + ((cellHash(i, 21) + t * 0.008 * (i % 3 + 1)) % 1) * L.mazeW;
    const fy = L.mazeY + (cellHash(i, 22) + Math.sin(t * 0.6 + i * 2.1) * 0.012) * L.mazeH;
    const a = 0.25 + 0.55 * Math.abs(Math.sin(t * 1.3 + i * 1.7));
    ctx.fillStyle = `rgba(190,255,170,${a})`;
    ctx.beginPath(); ctx.arc(fx, fy, 1.8, 0, 7); ctx.fill();
  }

  // dusk vignette over the maze, lantern keeps the centre warm and clear
  const [pxx, pyy] = cellCenter(L, state.px, state.py);
  const vg = ctx.createRadialGradient(pxx, pyy, c * 2.2, pxx, pyy, Math.max(L.mazeW, L.mazeH) * 0.72);
  vg.addColorStop(0, 'rgba(8,10,28,0)');
  vg.addColorStop(0.55, 'rgba(8,10,28,0.16)');
  vg.addColorStop(1, 'rgba(6,8,24,0.5)');
  ctx.fillStyle = vg;
  roundRect(L.mazeX - 12, L.mazeY - 12, L.mazeW + 24, L.mazeH + 24, 18); ctx.fill();
  ctx.restore();
}

function drawShard(L, t, s) {
  const c = L.cell;
  const [x, y0] = cellCenter(L, s.x, s.y);
  const y = y0 + Math.sin(t * 2.2 + s.x * 1.3 + s.y) * c * 0.07;
  const b = brightness(s.x, s.y);
  const glowR = c * (state.explored[idx(state.spec.cols, s.x, s.y)] ? 1.15 : 0.55);
  const g = ctx.createRadialGradient(x, y, 2, x, y, glowR);
  g.addColorStop(0, `rgba(255,233,168,${0.5 * b + 0.12})`); g.addColorStop(1, 'rgba(255,233,168,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, glowR, 0, 7); ctx.fill();
  crescent(x, y, c * 0.3, `rgba(255,240,190,${0.35 + 0.65 * b})`, -0.5 + Math.sin(t * 1.6 + s.x) * 0.14);
  // sparkles
  for (let i = 0; i < 3; i++) {
    const a = t * 1.8 + i * 2.1 + s.x;
    ctx.fillStyle = `rgba(255,255,230,${0.8 * b})`;
    ctx.beginPath(); ctx.arc(x + Math.cos(a) * c * 0.42, y + Math.sin(a) * c * 0.34, 1.7, 0, 7); ctx.fill();
  }
}

function drawExit(L, t, exit) {
  const c = L.cell;
  const [x, y] = cellCenter(L, exit.x, exit.y);
  const open = state.unlocked;
  // beacon of light so the way out is always worth finding
  const pulse = 0.75 + 0.25 * Math.sin(t * 2.4);
  const g = ctx.createRadialGradient(x, y, 2, x, y, c * (open ? 2.1 : 1.35) * pulse);
  g.addColorStop(0, open ? 'rgba(120,255,200,0.55)' : 'rgba(255,210,120,0.34)');
  g.addColorStop(1, 'rgba(120,255,200,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, c * 2.1, 0, 7); ctx.fill();
  // stone arch
  const w = c * 0.78, h = c * 0.92;
  ctx.fillStyle = '#8b93a8';
  roundRect(x - w / 2, y - h / 2, c * 0.16, h, 3); ctx.fill();
  roundRect(x + w / 2 - c * 0.16, y - h / 2, c * 0.16, h, 3); ctx.fill();
  ctx.fillStyle = '#a7aec2';
  roundRect(x - w / 2 - 2, y - h / 2 - c * 0.13, w + 4, c * 0.17, 4); ctx.fill();
  // portal
  const pg = ctx.createLinearGradient(x, y - h / 2, x, y + h / 2);
  if (open) { pg.addColorStop(0, '#c9ffe4'); pg.addColorStop(1, '#2fbf8f'); }
  else { pg.addColorStop(0, '#4a4f6e'); pg.addColorStop(1, '#232740'); }
  ctx.fillStyle = pg;
  roundRect(x - w / 2 + c * 0.16, y - h / 2 + c * 0.05, w - c * 0.32, h - c * 0.05, c * 0.18); ctx.fill();
  if (open) {
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.6;
    for (let i = 0; i < 3; i++) {
      const yy = y - h * 0.28 + i * h * 0.26 + Math.sin(t * 3 + i) * 2;
      ctx.beginPath(); ctx.moveTo(x - w * 0.22, yy); ctx.quadraticCurveTo(x, yy - 5, x + w * 0.22, yy); ctx.stroke();
    }
  } else {
    // chains + padlock
    ctx.strokeStyle = '#c8cede'; ctx.lineWidth = Math.max(2, c * 0.06);
    ctx.beginPath(); ctx.moveTo(x - w * 0.3, y - h * 0.2); ctx.lineTo(x + w * 0.3, y + h * 0.14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + w * 0.3, y - h * 0.2); ctx.lineTo(x - w * 0.3, y + h * 0.14); ctx.stroke();
    ctx.fillStyle = '#f5c95c';
    roundRect(x - c * 0.13, y - c * 0.02, c * 0.26, c * 0.24, 3); ctx.fill();
    ctx.strokeStyle = '#f5c95c'; ctx.lineWidth = Math.max(2, c * 0.055);
    ctx.beginPath(); ctx.arc(x, y - c * 0.02, c * 0.1, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = '#3a2a08'; ctx.beginPath(); ctx.arc(x, y + c * 0.1, c * 0.04, 0, 7); ctx.fill();
  }
  crescent(x, y - h / 2 - c * 0.24, c * 0.15, open ? '#c9ffe4' : '#ffe9a8', -0.5);
  ctx.fillStyle = 'rgba(10,16,32,0.88)';
  const labelW = c * (open ? 1.7 : 0.95);
  const labelX = clamp(x - labelW / 2, L.mazeX + 2, L.mazeX + L.mazeW - labelW - 2);
  roundRect(labelX, y + h / 2 + c * 0.04, labelW, c * 0.34, 5); ctx.fill();
  text(open ? 'EXIT — OPEN' : 'EXIT', labelX + labelW / 2, y + h / 2 + c * 0.22, { size: Math.max(8, c * 0.26), align: 'center', weight: 800, color: open ? '#9ff5d2' : '#ffe9a8' });
}

function drawPlayer(L, t) {
  const c = L.cell;
  const [x, yBase] = cellCenter(L, state.px, state.py);
  const moving = !!state.moving;
  const bob = moving ? Math.abs(Math.sin(t * 13)) * c * 0.07 : Math.sin(t * 2) * c * 0.02;
  const y = yBase - bob;
  const f = state.facing;
  // lantern glow (under the figure, over the floor)
  const lx = x + f * c * 0.42, ly = y + c * 0.16 + Math.sin(t * (moving ? 9 : 2.4)) * c * 0.05;
  const glow = ctx.createRadialGradient(lx, ly, 2, lx, ly, c * 3.1);
  glow.addColorStop(0, 'rgba(255,205,110,0.42)');
  glow.addColorStop(0.4, 'rgba(255,180,90,0.16)');
  glow.addColorStop(1, 'rgba(255,180,90,0)');
  ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(lx, ly, c * 3.1, 0, 7); ctx.fill();
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath(); ctx.ellipse(x, yBase + c * 0.36, c * 0.3, c * 0.1, 0, 0, 7); ctx.fill();
  // cloak
  const sway = moving ? Math.sin(t * 13) * c * 0.04 : 0;
  ctx.fillStyle = '#1f7a72';
  ctx.beginPath();
  ctx.moveTo(x - c * 0.1, y - c * 0.28);
  ctx.quadraticCurveTo(x - c * 0.42, y + c * 0.18, x - c * 0.34 + sway, y + c * 0.4);
  ctx.quadraticCurveTo(x, y + c * 0.48, x + c * 0.34 + sway, y + c * 0.4);
  ctx.quadraticCurveTo(x + c * 0.42, y + c * 0.18, x + c * 0.1, y - c * 0.28);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#2a9a8e';
  ctx.beginPath();
  ctx.moveTo(x - c * 0.1, y - c * 0.28);
  ctx.quadraticCurveTo(x - c * 0.3, y + c * 0.16, x - c * 0.24 + sway, y + c * 0.38);
  ctx.quadraticCurveTo(x - c * 0.02, y + c * 0.42, x + c * 0.06, y - c * 0.2);
  ctx.closePath(); ctx.fill();
  // hood + face
  ctx.fillStyle = '#17635c';
  ctx.beginPath(); ctx.arc(x, y - c * 0.34, c * 0.27, 0, 7); ctx.fill();
  ctx.fillStyle = '#ffd9b0';
  ctx.beginPath(); ctx.arc(x + f * c * 0.05, y - c * 0.31, c * 0.185, 0, 7); ctx.fill();
  ctx.fillStyle = '#5a3a22'; // hair fringe
  ctx.beginPath(); ctx.arc(x + f * c * 0.05, y - c * 0.4, c * 0.17, Math.PI * 1.05, Math.PI * 1.95); ctx.fill();
  ctx.fillStyle = '#26303c'; // eyes look the way you walk
  ctx.beginPath(); ctx.arc(x + f * c * 0.11, y - c * 0.31, Math.max(1.3, c * 0.032), 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(x + f * c * 0.0, y - c * 0.31, Math.max(1.3, c * 0.032), 0, 7); ctx.fill();
  ctx.strokeStyle = '#b06a4a'; ctx.lineWidth = Math.max(1.2, c * 0.03); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(x + f * c * 0.06, y - c * 0.24, c * 0.07, 0.25, Math.PI - 0.9); ctx.stroke();
  // scarf
  ctx.fillStyle = '#f5c95c';
  roundRect(x - c * 0.2, y - c * 0.16, c * 0.4, c * 0.11, c * 0.05); ctx.fill();
  ctx.fillRect(x - f * c * 0.26 - c * 0.05, y - c * 0.12, c * 0.1, c * 0.3 + sway);
  // arm + lantern
  ctx.strokeStyle = '#17635c'; ctx.lineWidth = Math.max(3, c * 0.11); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x + f * c * 0.16, y - c * 0.02); ctx.lineTo(lx - f * c * 0.05, ly - c * 0.14); ctx.stroke();
  ctx.strokeStyle = '#3a3f52'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(lx, ly - c * 0.17, c * 0.07, Math.PI, 0); ctx.stroke();
  ctx.fillStyle = '#2c3044';
  roundRect(lx - c * 0.13, ly - c * 0.16, c * 0.26, c * 0.34, 3); ctx.fill();
  const flame = 0.85 + 0.15 * Math.sin(t * 11);
  ctx.fillStyle = `rgba(255,${Math.round(205 * flame)},110,0.98)`;
  roundRect(lx - c * 0.085, ly - c * 0.1, c * 0.17, c * 0.22, 3); ctx.fill();
  ctx.fillStyle = '#fff3cf';
  ctx.beginPath(); ctx.ellipse(lx, ly, c * 0.045, c * 0.085 * flame, 0, 0, 7); ctx.fill();
}

// ---------- HUD + side panel ----------
function drawHud(L, t) {
  panel(14, 10, L.W - 28, 44);
  crescent(42, 32, 13, '#ffe9a8');
  text('LANTERN LABYRINTH', 64, 32, { size: 17, weight: 800, color: '#f7e7b4' });
  const midX = L.W / 2;
  text(`LEVEL ${state.level} · ${state.spec.name}`, 292, 32, { size: 12.5, weight: 700, color: '#aebadd' });
  // timer + steps, the run counted
  text('TIME', midX - 10, 24, { size: 9, weight: 800, color: '#8fa0c4', align: 'center' });
  text(fmtTime(state.elapsed), midX - 10, 42, { size: 19, weight: 800, align: 'center', font: "'SF Mono', Consolas, monospace", color: state.started ? '#ffffff' : '#aebadd' });
  text('STEPS', midX + 82, 24, { size: 9, weight: 800, color: '#8fa0c4', align: 'center' });
  text(String(state.steps), midX + 82, 42, { size: 19, weight: 800, align: 'center', font: "'SF Mono', Consolas, monospace" });
  text(`PAR ${state.data.parSteps}`, midX + 128, 32, { size: 11, weight: 700, color: '#8fa0c4' });
  // shards
  const total = state.data.shards.length;
  for (let i = 0; i < total; i++) {
    const x = midX + 196 + i * 30;
    if (i < state.shardsGot) crescent(x, 32, 11, '#ffe9a8');
    else crescent(x, 32, 11, 'rgba(160,170,200,0.35)');
  }
  text(state.unlocked ? 'GATE OPEN' : `${state.shardsGot}/${total} SHARDS`, midX + 196 + total * 30 + 8, 32,
    { size: 12, weight: 800, color: state.unlocked ? '#9ff5d2' : '#ffe9a8' });
  // buttons top-right
  const bw = 74;
  button('pause', state.mode === 'paused' ? '▶ Resume' : '❚❚ Pause', L.W - 14 - bw * 3 - 16, 17, bw, 30, { size: 12 });
  button('mute', sound.muted ? '🔇 Muted' : '🔊 Sound', L.W - 14 - bw * 2 - 8, 17, bw, 30, { size: 12 });
  button('help', '? Help', L.W - 14 - bw, 17, bw, 30, { size: 12 });
}

function drawMinimap(L, x, y, w) {
  const { cols, rows } = state.spec;
  const { maze, exit, shards } = state.data;
  const mc = Math.min(w / cols, 190 / rows);
  const mw = mc * cols, mh = mc * rows;
  const ox = x + (w - mw) / 2, oy = y;
  roundRect(ox - 6, oy - 6, mw + 12, mh + 12, 10);
  ctx.fillStyle = '#0d1728'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,233,168,0.25)'; ctx.stroke();
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    if (!state.explored[idx(cols, cx, cy)]) continue;
    ctx.fillStyle = (cx + cy) % 2 ? '#33523f' : '#3a5c46';
    ctx.fillRect(ox + cx * mc, oy + cy * mc, mc + 0.5, mc + 0.5);
  }
  ctx.strokeStyle = 'rgba(20,40,28,0.9)'; ctx.lineWidth = Math.max(1, mc * 0.22); ctx.lineCap = 'round';
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    if (!state.explored[idx(cols, cx, cy)]) continue;
    const wmask = maze.walls[idx(cols, cx, cy)];
    const x0 = ox + cx * mc, y0 = oy + cy * mc;
    ctx.beginPath();
    if (wmask & 1) { ctx.moveTo(x0, y0); ctx.lineTo(x0 + mc, y0); }
    if (wmask & 8) { ctx.moveTo(x0, y0); ctx.lineTo(x0, y0 + mc); }
    if (cy === rows - 1 && (wmask & 4)) { ctx.moveTo(x0, y0 + mc); ctx.lineTo(x0 + mc, y0 + mc); }
    if (cx === cols - 1 && (wmask & 2)) { ctx.moveTo(x0 + mc, y0); ctx.lineTo(x0 + mc, y0 + mc); }
    ctx.stroke();
  }
  // exit always marked: the moon-beacon you are heading for
  const ex = ox + (exit.x + 0.5) * mc, ey = oy + (exit.y + 0.5) * mc;
  ctx.fillStyle = state.unlocked ? '#5cf2b8' : '#ffd97a';
  ctx.beginPath(); ctx.arc(ex, ey, Math.max(3.5, mc * 0.42), 0, 7); ctx.fill();
  text('EXIT', ex, ey - mc * 0.75, { size: 9, weight: 800, align: 'center', color: state.unlocked ? '#5cf2b8' : '#ffd97a' });
  for (const s of shards) {
    if (s.taken || !state.explored[idx(cols, s.x, s.y)]) continue;
    crescent(ox + (s.x + 0.5) * mc, oy + (s.y + 0.5) * mc, Math.max(3, mc * 0.36), '#ffe9a8');
  }
  // player dot with pulse
  const px = ox + (state.px + 0.5) * mc, py = oy + (state.py + 0.5) * mc;
  ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(px, py, Math.max(5, mc * 0.6) + Math.sin(now() * 4) * 1.5, 0, 7); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(px, py, Math.max(3, mc * 0.34), 0, 7); ctx.fill();
  return mh + 12;
}

function drawPanel(L, t) {
  if (!L.panelW) return;
  const x = L.panelX, w = L.panelW, y = L.topH + 10, h = L.H - L.topH - 24;
  panel(x, y, w, h);
  let cy = y + 26;
  text('YOUR MAP', x + 18, cy, { size: 12, weight: 800, color: '#ffe9a8' });
  text(`${exploredPct()}% explored`, x + w - 18, cy, { size: 12, weight: 700, color: '#aebadd', align: 'right' });
  cy += 16;
  cy += drawMinimap(L, x + 14, cy, w - 28) + 14;
  // explored bar
  roundRect(x + 18, cy, w - 36, 8, 4); ctx.fillStyle = 'rgba(255,255,255,0.1)'; ctx.fill();
  roundRect(x + 18, cy, (w - 36) * exploredPct() / 100, 8, 4); ctx.fillStyle = '#57c98a'; ctx.fill();
  cy += 30;
  // objective + compass
  text('OBJECTIVE', x + 18, cy, { size: 11, weight: 800, color: '#8fa0c4' }); cy += 20;
  const total = state.data.shards.length;
  const obj = (state.mode === 'complete' || state.mode === 'finished')
    ? 'Through the gate — well walked, lantern-bearer.'
    : state.unlocked
    ? 'The gate is open — walk into the green light!'
    : `Gather ${total - state.shardsGot} more moon shard${total - state.shardsGot === 1 ? '' : 's'} to unchain the gate.`;
  wrapText(obj, x + 18, cy, w - 36, 15, '#e8ecf7'); cy += 38;
  if (state.compass && state.compass.d > 0) {
    const dx = state.compass.x - state.cx, dy = state.compass.y - state.cy;
    const ang = Math.atan2(dy, dx);
    ctx.save(); ctx.translate(x + 34, cy + 8); ctx.rotate(ang);
    ctx.fillStyle = state.unlocked ? '#5cf2b8' : '#ffd97a';
    ctx.beginPath(); ctx.moveTo(13, 0); ctx.lineTo(-7, -7); ctx.lineTo(-3, 0); ctx.lineTo(-7, 7); ctx.closePath(); ctx.fill();
    ctx.restore();
    text(`${state.unlocked ? 'Open gate' : 'Nearest shard'} · ${state.compass.d} steps by path`, x + 58, cy + 8, { size: 12.5, weight: 600, color: '#cfd8f2' });
  }
  cy += 38;
  // legend
  text('LEGEND', x + 18, cy, { size: 11, weight: 800, color: '#8fa0c4' }); cy += 20;
  crescent(x + 28, cy, 8, '#ffe9a8'); text('Moon shard — collect them all', x + 46, cy, { size: 12.5 });
  cy += 22;
  ctx.fillStyle = '#ffd97a'; ctx.beginPath(); ctx.arc(x + 28, cy, 6, 0, 7); ctx.fill();
  text('Exit gate — chained at first', x + 46, cy, { size: 12.5 });
  cy += 22;
  ctx.fillStyle = 'rgba(255,217,122,0.8)'; ctx.beginPath(); ctx.arc(x + 28, cy, 3.5, 0, 7); ctx.fill();
  text('Your breadcrumbs', x + 46, cy, { size: 12.5 });
  cy += 34;
  text('CONTROLS', x + 18, cy, { size: 11, weight: 800, color: '#8fa0c4' }); cy += 20;
  for (const line of [
    'WASD / arrows — walk the hedge paths',
    'Click an explored path — walk there',
    'Hover — preview the route',
    'R restart · G new garden · P pause',
    'M mute · H help · Enter confirm',
  ]) { text(line, x + 18, cy, { size: 12.5, color: '#cfd8f2' }); cy += 20; }
  cy += 8;
  const best = bestTime();
  text(`Seed ${state.seedLabel} · Level ${state.level} of 5${state.endless ? ' (endless)' : ''}`, x + 18, cy, { size: 12, color: '#8fa0c4' }); cy += 20;
  text(best ? `Best time on this level: ${fmtTime(best)}` : 'No finish yet on this level — set one!', x + 18, cy, { size: 12, color: '#8fa0c4' }); cy += 26;
  button('restart', '↻ Restart level (R)', x + 18, cy, (w - 44) / 2, 34, { size: 12.5 });
  button('newgarden', '✦ New garden (G)', x + 26 + (w - 44) / 2, cy, (w - 44) / 2, 34, { size: 12.5 });
}

function wrapText(str, x, y, maxW, size, color) {
  ctx.font = `600 ${size}px 'Segoe UI', system-ui, sans-serif`;
  const words = str.split(' ');
  let line = '', ly = y;
  for (const word of words) {
    if (ctx.measureText(`${line} ${word}`).width > maxW && line) {
      text(line, x, ly, { size, color }); line = word; ly += size + 5;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) text(line, x, ly, { size, color });
  return ly;
}

function drawToast(L) {
  if (!state.message || now() > state.messageUntil) return;
  ctx.font = "600 15px 'Segoe UI', system-ui, sans-serif";
  const w = Math.min(L.mazeW, ctx.measureText(state.message).width + 44);
  const x = L.mazeX + (L.mazeW - w) / 2, y = L.mazeY + L.mazeH - 46;
  panel(x, y, w, 36, 'rgba(10,16,32,0.9)');
  text(state.message, x + w / 2, y + 19, { size: 15, align: 'center', color: '#f7e7b4', weight: 600 });
}

// ---------- overlays ----------
function overlayBox(L, w, h) {
  ctx.fillStyle = 'rgba(5,8,18,0.62)';
  ctx.fillRect(0, 0, L.W, L.H);
  const x = (L.W - w) / 2, y = (L.H - h) / 2;
  panel(x, y, w, h, 'rgba(14,22,42,0.96)');
  return { x, y, w, h };
}
function drawTitle(L, t) {
  const { x, y, w } = overlayBox(L, 620, 520);
  crescent(x + w / 2, y + 74, 30, '#ffe9a8', -0.5 + Math.sin(t * 1.4) * 0.08);
  text('LANTERN LABYRINTH', x + w / 2, y + 140, { size: 42, weight: 800, align: 'center', color: '#f7e7b4' });
  text('a moonshard maze at dusk', x + w / 2, y + 172, { size: 16, align: 'center', color: '#aebadd', weight: 600 });
  const lines = [
    'The garden hedge has grown into a labyrinth, and the',
    'gate home is chained with moonlight. Carry your lantern,',
    'gather every moon shard hidden in the dead ends, and',
    'your map will fill in as you explore. Five gardens await —',
    'each larger, darker, and more tangled than the last.',
  ];
  lines.forEach((s, i) => text(s, x + w / 2, y + 212 + i * 24, { size: 15.5, align: 'center', color: '#dbe3f7', weight: 500 }));
  text('WASD / arrows to walk · click an explored path to stroll there', x + w / 2, y + 352, { size: 14, align: 'center', color: '#9ff5d2', weight: 700 });
  text('Timed and step-counted · par to beat on every level', x + w / 2, y + 376, { size: 13.5, align: 'center', color: '#8fa0c4' });
  button('start', '▶  Light the lantern — Level 1', x + w / 2 - 170, y + 404, 340, 52, { primary: true, size: 17 });
  text(`Garden seed ${state.seedLabel} — add ?seed=anything for a shared maze`, x + w / 2, y + 486, { size: 12, align: 'center', color: '#7286ad' });
}
function drawHelp(L) {
  const { x, y, w } = overlayBox(L, 560, 470);
  text('HOW TO PLAY', x + w / 2, y + 46, { size: 28, weight: 800, align: 'center', color: '#f7e7b4' });
  const rows = [
    ['Walk', 'WASD or arrow keys (hold to keep walking)'],
    ['Stroll', 'Click any explored path — you pathfind there'],
    ['Preview', 'Hover an explored cell to see the route'],
    ['Goal', 'Collect all moon shards, then enter the gate'],
    ['Map', 'Fills in as you explore; EXIT is always marked'],
    ['Compass', 'Points to the nearest shard (or the open gate)'],
    ['Score', 'Timer + steps vs par; earn up to 3 stars'],
    ['Keys', 'R restart · G new garden · P pause · M mute'],
  ];
  rows.forEach(([k, v], i) => {
    text(k, x + 44, y + 96 + i * 36, { size: 15, weight: 800, color: '#9ff5d2' });
    text(v, x + 140, y + 96 + i * 36, { size: 15, color: '#dbe3f7', weight: 500 });
  });
  button('closehelp', 'Back to the garden', x + w / 2 - 120, y + 398, 240, 44, { primary: true, size: 15 });
}
function drawPaused(L) {
  const { x, y, w } = overlayBox(L, 420, 300);
  text('PAUSED', x + w / 2, y + 62, { size: 34, weight: 800, align: 'center', color: '#f7e7b4' });
  text('The fireflies wait with you.', x + w / 2, y + 102, { size: 15, align: 'center', color: '#aebadd' });
  button('resume', '▶ Resume', x + w / 2 - 120, y + 140, 240, 46, { primary: true });
  button('restart', '↻ Restart level', x + w / 2 - 120, y + 198, 240, 42);
}
function starsRow(cx, cy, n, t) {
  for (let i = 0; i < 3; i++) {
    const x = cx + (i - 1) * 64;
    const pop = 1 + (i < n ? Math.max(0, Math.sin(t * 3 - i * 0.7)) * 0.12 : 0);
    ctx.save(); ctx.translate(x, cy); ctx.scale(pop, pop);
    ctx.beginPath();
    for (let p = 0; p < 10; p++) {
      const r = p % 2 ? 11 : 26, a = -Math.PI / 2 + p * Math.PI / 5;
      const px = Math.cos(a) * r, py = Math.sin(a) * r;
      p ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = i < n ? '#ffd97a' : 'rgba(160,170,200,0.3)';
    ctx.fill();
    if (i < n) { ctx.strokeStyle = '#fff3cf'; ctx.lineWidth = 1.5; ctx.stroke(); }
    ctx.restore();
  }
}
function drawComplete(L, t, finished) {
  const { x, y, w } = overlayBox(L, 560, finished ? 520 : 470);
  crescent(x + w / 2, y + 58, 24, finished ? '#9ff5d2' : '#ffe9a8');
  text(finished ? 'THE GARDEN IS YOURS' : `LEVEL ${state.level} COMPLETE`, x + w / 2, y + 112,
    { size: 32, weight: 800, align: 'center', color: '#f7e7b4' });
  text(finished
    ? 'Five gardens, every shard, one steady lantern. You found your way home.'
    : `${state.spec.name} — the gate swings shut behind you.`,
    x + w / 2, y + 146, { size: 14.5, align: 'center', color: '#aebadd' });
  starsRow(x + w / 2, y + 196, state.stars, t);
  const stats = finished
    ? [['Total time', fmtTime(state.totalTime)], ['Total steps', String(state.totalSteps)], ['Final level', `${fmtTime(state.elapsed)} · ${state.steps} steps`]]
    : [['Time', fmtTime(state.elapsed)], ['Steps', `${state.steps}  (par ${state.data.parSteps})`], ['Map explored', `${exploredPct()}%`]];
  stats.forEach(([k, v], i) => {
    text(k, x + w / 2 - 130, y + 252 + i * 34, { size: 15, color: '#8fa0c4', weight: 700 });
    text(v, x + w / 2 + 130, y + 252 + i * 34, { size: 17, color: '#ffffff', weight: 800, align: 'right', font: "'SF Mono', Consolas, monospace" });
  });
  const by = y + (finished ? 386 : 366);
  if (finished) {
    button('endless', '✦ Keep wandering (endless gardens)', x + w / 2 - 190, by, 380, 48, { primary: true, size: 15 });
    button('again', '↻ Play again from Level 1', x + w / 2 - 190, by + 60, 380, 42);
  } else {
    button('next', `▶  Level ${state.level + 1} — ${levelSpec(state.level + 1).name}`, x + w / 2 - 190, by, 380, 48, { primary: true, size: 15 });
    button('replay', '↻ Replay for a better time', x + w / 2 - 190, by + 60, 380, 40, { size: 13.5 });
  }
}

// ---------- actions ----------
function startGame() {
  sound.ensure(); sound.click();
  state.endless = false;
  loadLevel(1, { keepTotals: false });
  state.mode = 'playing';
}
function doAction(id) {
  sound.ensure();
  switch (id) {
    case 'start': startGame(); break;
    case 'pause':
      if (state.mode === 'playing') state.mode = 'paused';
      else if (state.mode === 'paused') state.mode = 'playing';
      sound.click(); break;
    case 'resume': state.mode = 'playing'; sound.click(); break;
    case 'mute': sound.toggleMute(); if (!sound.muted) sound.click(); break;
    case 'help':
      if (state.mode !== 'help') { state.helpFrom = state.mode; state.mode = 'help'; }
      sound.click(); break;
    case 'closehelp': state.mode = state.helpFrom === 'help' ? 'playing' : state.helpFrom; sound.click(); break;
    case 'restart': loadLevel(state.level); state.mode = 'playing'; sound.click(); break;
    case 'newgarden':
      state.baseSeed = (Math.random() * 1e9) | 0;
      state.seedLabel = String(state.baseSeed % 100000);
      loadLevel(state.level); state.mode = 'playing'; sound.click(); break;
    case 'next': loadLevel(state.level + 1); state.mode = 'playing'; sound.click(); break;
    case 'replay': loadLevel(state.level); state.mode = 'playing'; sound.click(); break;
    case 'endless': state.endless = true; loadLevel(state.level + 1); state.mode = 'playing'; sound.click(); break;
    case 'again': startGame(); break;
  }
}

// ---------- input ----------
const KEY_DIRS = {
  arrowup: 'north', w: 'north', arrowdown: 'south', s: 'south',
  arrowleft: 'west', a: 'west', arrowright: 'east', d: 'east',
};
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (KEY_DIRS[k]) {
    e.preventDefault();
    if (state.mode === 'playing') {
      const d = KEY_DIRS[k];
      state.pathQueue = [];
      state.held = state.held.filter((h) => h !== d);
      state.held.push(d);
    }
    return;
  }
  if (k === 'enter' || k === ' ') {
    e.preventDefault();
    if (state.mode === 'title') doAction('start');
    else if (state.mode === 'complete') doAction('next');
    else if (state.mode === 'finished') doAction('endless');
    else if (state.mode === 'paused') doAction('resume');
    else if (state.mode === 'help') doAction('closehelp');
  } else if (k === 'p' || k === 'escape') {
    if (state.mode === 'help') doAction('closehelp');
    else if (state.mode === 'playing' || state.mode === 'paused') doAction('pause');
  } else if (k === 'm') doAction('mute');
  else if (k === 'h') doAction(state.mode === 'help' ? 'closehelp' : 'help');
  else if (k === 'r' && state.mode !== 'title') doAction('restart');
  else if (k === 'g' && state.mode !== 'title') doAction('newgarden');
});
addEventListener('keyup', (e) => {
  const d = KEY_DIRS[e.key.toLowerCase()];
  if (d) state.held = state.held.filter((h) => h !== d);
});

function mouseCell(L) {
  const { x, y } = state.mouse;
  const cx = Math.floor((x - L.mazeX) / L.cell), cy = Math.floor((y - L.mazeY) / L.cell);
  if (cx < 0 || cy < 0 || cx >= state.spec.cols || cy >= state.spec.rows) return null;
  return { x: cx, y: cy };
}
function refreshHover() {
  state.hoverPath = null;
  if (state.mode !== 'playing' || !state.layout) return;
  const cell = mouseCell(state.layout);
  state.mouse.cell = cell;
  if (!cell) return;
  if (!state.explored[idx(state.spec.cols, cell.x, cell.y)]) return;
  const path = findPath(state.data.maze, state.cx, state.cy, cell.x, cell.y);
  if (path && path.length) state.hoverPath = path;
}
canvas.addEventListener('mousemove', (e) => {
  state.mouse.x = e.clientX; state.mouse.y = e.clientY;
  refreshHover();
});
canvas.addEventListener('click', (e) => {
  state.mouse.x = e.clientX; state.mouse.y = e.clientY;
  for (const b of [...state.buttons].reverse()) {
    if (e.clientX >= b.x && e.clientX <= b.x + b.w && e.clientY >= b.y && e.clientY <= b.y + b.h) {
      doAction(b.id); return;
    }
  }
  if (state.mode !== 'playing' || !state.layout) return;
  const cell = mouseCell(state.layout);
  if (!cell) return;
  sound.ensure();
  if (!state.explored[idx(state.spec.cols, cell.x, cell.y)]) {
    setMessage('That path is still dark — explore closer first, then click to stroll.', 2.6);
    return;
  }
  const path = findPath(state.data.maze, state.cx, state.cy, cell.x, cell.y);
  if (path && path.length) {
    state.pathQueue = path;
    state.held = [];
    sound.click();
    setMessage(`Strolling ${path.length} steps… (any key takes back control)`, 2);
  }
});
// touch: swipe to walk, tap to stroll / press buttons
let touchStart = null;
canvas.addEventListener('touchstart', (e) => {
  const t = e.changedTouches[0];
  touchStart = { x: t.clientX, y: t.clientY };
}, { passive: true });
canvas.addEventListener('touchend', (e) => {
  if (!touchStart) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y;
  touchStart = null;
  if (Math.hypot(dx, dy) > 28 && state.mode === 'playing') {
    const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : (dy > 0 ? 'south' : 'north');
    state.pathQueue = [];
    state.held = [dir];
    setTimeout(() => { state.held = state.held.filter((h) => h !== dir); }, 420);
  } else {
    canvas.dispatchEvent(new MouseEvent('click', { clientX: t.clientX, clientY: t.clientY }));
  }
}, { passive: true });

// ---------- deterministic screenshot states (?shot=cover|title|play|complete) ----------
function walkRoute(cells, { collect = true } = {}) {
  for (const cell of cells) {
    state.cx = cell.x; state.cy = cell.y; state.px = cell.x; state.py = cell.y;
    state.steps++;
    reveal(cell.x, cell.y);
    const key = idx(state.spec.cols, cell.x, cell.y);
    if (!state.trailSet.has(key)) { state.trailSet.add(key); state.trail.push({ ...cell }); }
    if (collect) for (const s of state.data.shards) {
      if (!s.taken && s.x === cell.x && s.y === cell.y) { s.taken = true; state.shardsGot++; }
    }
  }
  state.unlocked = state.shardsGot >= state.data.shards.length;
  updateCompass();
}
function setupShot() {
  const seed = params.get('seed') || 'lantern';
  state.baseSeed = hashSeed(seed); state.seedLabel = seed;
  if (SHOT === 'title') {
    loadLevel(1, { keepTotals: false });
    // a little explored garden glows behind the title card
    const s = state.data.shards[0];
    const route = findPath(state.data.maze, state.cx, state.cy, s.x, s.y) || [];
    walkRoute(route.slice(0, Math.floor(route.length * 0.32)), { collect: false });
    state.cx = state.data.start.x; state.cy = state.data.start.y;
    state.px = state.cx; state.py = state.cy;
    state.trail = [{ x: state.cx, y: state.cy }];
    updateCompass();
    state.mode = 'title'; state.steps = 0; state.elapsed = 0; state.started = false;
    return;
  }
  if (SHOT === 'play') {
    loadLevel(3, { keepTotals: false });
    const [a, b] = state.data.shards;
    walkRoute(findPath(state.data.maze, state.cx, state.cy, a.x, a.y) || []);
    const toward = findPath(state.data.maze, state.cx, state.cy, b.x, b.y) || [];
    walkRoute(toward.slice(0, Math.floor(toward.length * 0.55)));
    state.elapsed = 74.6; state.started = true; state.mode = 'playing';
    setMessage('One shard found — two still glimmer in the dark.', 999);
    return;
  }
  if (SHOT === 'complete') {
    loadLevel(2, { keepTotals: false });
    for (const s of [...state.data.shards]) walkRoute(findPath(state.data.maze, state.cx, state.cy, s.x, s.y) || []);
    walkRoute(findPath(state.data.maze, state.cx, state.cy, state.data.exit.x, state.data.exit.y) || []);
    state.elapsed = 96.4; state.started = true;
    state.stars = 3; state.mode = 'complete';
    state.totalTime = state.elapsed; state.totalSteps = state.steps;
    return;
  }
  // cover (default): mid-adventure, lantern lit, one shard in hand, gate in view of the map
  loadLevel(2, { keepTotals: false });
  const [a, b] = state.data.shards;
  walkRoute(findPath(state.data.maze, state.cx, state.cy, a.x, a.y) || []);
  const toward = findPath(state.data.maze, state.cx, state.cy, b.x, b.y) || [];
  walkRoute(toward.slice(0, Math.floor(toward.length * 0.62)));
  state.facing = 1;
  state.elapsed = 58.3; state.started = true; state.mode = 'playing';
  setMessage('Moon shard 1 of 3 — follow the compass to the next glimmer.', 999);
}

// ---------- main loop ----------
function frame() {
  const tNow = performance.now();
  const dt = Math.min(0.05, (tNow - state.lastTick) / 1000);
  state.lastTick = tNow;
  if (!SHOT) update(dt);
  const L = computeLayout(innerWidth, innerHeight);
  state.layout = L;
  state.buttons = [];
  const t = SHOT ? FROZEN_T : tNow / 1000;
  drawBackground(L, t);
  drawMaze(L, t);
  drawHud(L, t);
  drawPanel(L, t);
  if (state.mode === 'playing') drawToast(L);
  if (state.mode === 'title') drawTitle(L, t);
  else if (state.mode === 'help') drawHelp(L);
  else if (state.mode === 'paused') drawPaused(L);
  else if (state.mode === 'complete') drawComplete(L, t, false);
  else if (state.mode === 'finished') drawComplete(L, t, true);
  if (!SHOT) requestAnimationFrame(frame);
}

resize();
if (SHOT) { setupShot(); frame(); }
else { loadLevel(1, { keepTotals: false }); state.mode = 'title'; requestAnimationFrame(frame); }
