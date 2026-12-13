// Pure maze logic for Lantern Labyrinth: generation, BFS, placement.
// No browser dependencies, so the same code can be exercised from Node tests.

export const DIRS = [
  { name: 'north', dx: 0, dy: -1, bit: 1, opposite: 4 },
  { name: 'east', dx: 1, dy: 0, bit: 2, opposite: 8 },
  { name: 'south', dx: 0, dy: 1, bit: 4, opposite: 1 },
  { name: 'west', dx: -1, dy: 0, bit: 8, opposite: 2 },
];
export const DIR_BY_NAME = Object.fromEntries(DIRS.map((d) => [d.name, d]));

/** Deterministic PRNG (mulberry32) so a seed always grows the same hedge. */
export function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export const idx = (cols, x, y) => y * cols + x;
export const inBounds = (cols, rows, x, y) => x >= 0 && y >= 0 && x < cols && y < rows;

/**
 * Generate a maze with an iterative recursive-backtracker, then knock down a
 * few extra walls so there are loops (a pure tree maze has one long forced
 * route; loops reward exploration and make click-to-walk feel fair).
 * walls[i] is a bitmask of DIRS bits still standing.
 */
export function generateMaze(cols, rows, seed, loopChance = 0.09) {
  const rng = makeRng(seed);
  const walls = new Uint8Array(cols * rows).fill(15);
  const visited = new Uint8Array(cols * rows);
  const stack = [{ x: 0, y: rows - 1 }];
  visited[idx(cols, 0, rows - 1)] = 1;
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const options = DIRS.filter((d) => {
      const nx = cur.x + d.dx, ny = cur.y + d.dy;
      return inBounds(cols, rows, nx, ny) && !visited[idx(cols, nx, ny)];
    });
    if (!options.length) { stack.pop(); continue; }
    const d = options[Math.floor(rng() * options.length)];
    const nx = cur.x + d.dx, ny = cur.y + d.dy;
    walls[idx(cols, cur.x, cur.y)] &= ~d.bit;
    walls[idx(cols, nx, ny)] &= ~d.opposite;
    visited[idx(cols, nx, ny)] = 1;
    stack.push({ x: nx, y: ny });
  }
  // Extra openings -> loops. Only interior walls, each considered once.
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      for (const d of [DIRS[1], DIRS[2]]) { // east, south
        const nx = x + d.dx, ny = y + d.dy;
        if (!inBounds(cols, rows, nx, ny)) continue;
        if ((walls[idx(cols, x, y)] & d.bit) && rng() < loopChance) {
          walls[idx(cols, x, y)] &= ~d.bit;
          walls[idx(cols, nx, ny)] &= ~d.opposite;
        }
      }
    }
  }
  return { cols, rows, walls, seed };
}

export function canMove(maze, x, y, dir) {
  const nx = x + dir.dx, ny = y + dir.dy;
  if (!inBounds(maze.cols, maze.rows, nx, ny)) return false;
  return (maze.walls[idx(maze.cols, x, y)] & dir.bit) === 0;
}

export function neighbours(maze, x, y) {
  const out = [];
  for (const d of DIRS) if (canMove(maze, x, y, d)) out.push({ x: x + d.dx, y: y + d.dy, dir: d });
  return out;
}

export function degree(maze, x, y) { return neighbours(maze, x, y).length; }

/** Breadth-first distances (and parents) from a cell. Unreachable = -1. */
export function bfs(maze, sx, sy) {
  const dist = new Int32Array(maze.cols * maze.rows).fill(-1);
  const parent = new Int32Array(maze.cols * maze.rows).fill(-1);
  const queue = [idx(maze.cols, sx, sy)];
  dist[queue[0]] = 0;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const cx = cur % maze.cols, cy = Math.floor(cur / maze.cols);
    for (const n of neighbours(maze, cx, cy)) {
      const ni = idx(maze.cols, n.x, n.y);
      if (dist[ni] === -1) { dist[ni] = dist[cur] + 1; parent[ni] = cur; queue.push(ni); }
    }
  }
  return { dist, parent };
}

/** Shortest path as a list of cells (excluding start, including goal), or null. */
export function findPath(maze, sx, sy, gx, gy) {
  if (sx === gx && sy === gy) return [];
  const { dist, parent } = bfs(maze, sx, sy);
  const goal = idx(maze.cols, gx, gy);
  if (dist[goal] === -1) return null;
  const path = [];
  for (let cur = goal; cur !== idx(maze.cols, sx, sy); cur = parent[cur]) {
    path.push({ x: cur % maze.cols, y: Math.floor(cur / maze.cols) });
  }
  return path.reverse();
}

/**
 * Build a full level: start bottom-left, exit at (near) the farthest cell,
 * and `shardCount` moon shards placed in far dead-ends, spread apart, so the
 * player must detour rather than simply beeline for the gate.
 */
export function buildLevel(cols, rows, seed, shardCount = 3) {
  const maze = generateMaze(cols, rows, seed);
  const start = { x: 0, y: rows - 1 };
  const fromStart = bfs(maze, start.x, start.y).dist;

  // Exit: among the farthest 4% of cells prefer one near the top-right.
  let maxDist = 0;
  for (const d of fromStart) if (d > maxDist) maxDist = d;
  let exit = { x: cols - 1, y: 0 }, bestScore = -Infinity;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const d = fromStart[idx(cols, x, y)];
    if (d < maxDist * 0.9) continue;
    const score = d + (x / cols) * 4 - (y / rows) * 4;
    if (score > bestScore) { bestScore = score; exit = { x, y }; }
  }

  // Shards: score cells by distance + dead-end bonus, greedily pick spread out.
  const rng = makeRng(seed ^ 0x9e3779b9);
  const candidates = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    if ((x === start.x && y === start.y) || (x === exit.x && y === exit.y)) continue;
    const d = fromStart[idx(cols, x, y)];
    if (d < maxDist * 0.25) continue;
    const dead = degree(maze, x, y) === 1 ? 14 : 0;
    candidates.push({ x, y, score: d + dead + rng() * 6 });
  }
  candidates.sort((a, b) => b.score - a.score);
  const shards = [];
  for (const c of candidates) {
    if (shards.length >= shardCount) break;
    const spread = Math.min(cols, rows) * 0.42;
    if (shards.every((s) => Math.hypot(s.x - c.x, s.y - c.y) >= spread)) shards.push({ x: c.x, y: c.y, taken: false });
  }
  // Fallback (tiny mazes): relax the spread until we have enough.
  for (const c of candidates) {
    if (shards.length >= shardCount) break;
    if (!shards.some((s) => s.x === c.x && s.y === c.y)) shards.push({ x: c.x, y: c.y, taken: false });
  }

  // Par: a greedy nearest-shard tour ending at the exit (a fair, beatable bar).
  let parSteps = 0, at = start;
  const remaining = shards.map((s) => ({ x: s.x, y: s.y }));
  while (remaining.length) {
    let bi = 0, bd = Infinity;
    remaining.forEach((s, i) => {
      const d = bfs(maze, at.x, at.y).dist[idx(cols, s.x, s.y)];
      if (d < bd) { bd = d; bi = i; }
    });
    parSteps += bd; at = remaining.splice(bi, 1)[0];
  }
  parSteps += bfs(maze, at.x, at.y).dist[idx(cols, exit.x, exit.y)];

  return { maze, start, exit, shards, parSteps, maxDist };
}

export const LEVELS = [
  { name: 'The Outer Hedge', cols: 15, rows: 11, shards: 3 },
  { name: 'Firefly Hollow', cols: 19, rows: 13, shards: 3 },
  { name: 'The Stone Garden', cols: 23, rows: 15, shards: 3 },
  { name: 'Moonshard Deep', cols: 27, rows: 17, shards: 4 },
  { name: 'The Heart of the Labyrinth', cols: 31, rows: 19, shards: 4 },
];

export function levelSpec(levelNumber) {
  if (levelNumber <= LEVELS.length) return LEVELS[levelNumber - 1];
  const extra = levelNumber - LEVELS.length;
  return {
    name: `Beyond the Heart ${extra}`,
    cols: Math.min(41, 31 + extra * 2),
    rows: Math.min(25, 19 + extra),
    shards: 4,
  };
}
