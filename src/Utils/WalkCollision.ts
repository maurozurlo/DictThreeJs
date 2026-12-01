/**
 * Debug third-person walk — collision against a world-space triangle soup.
 *
 * Pure math, no three.js: the caller snapshots the street's meshes into a flat triangle array
 * (9 floats per triangle) and this module buckets it on a uniform XZ grid, then answers the three
 * questions a walker needs — "push me out of walls" (capsule as stacked spheres, horizontal push
 * only, so walls slide and floors/ceilings never shove), "where's the ground under me", and "how
 * far until this ray hits something" (camera pull-in, spawn picking).
 */

/** Triangles bucketed on a uniform XZ grid. Build with {@link buildCollisionWorld}. */
export interface CollisionWorld {
    /** World-space triangles, 9 floats each (ax ay az bx by bz cx cy cz). */
    readonly tris: Float32Array;
    readonly triCount: number;
    readonly cellSize: number;
    /** Cell key -> triangle indices overlapping that cell's XZ square. */
    readonly cells: Map<number, number[]>;
    /** Triangles too large to bucket (they'd span thousands of cells) — checked by every query. */
    readonly big: number[];
    /** Per-triangle visit stamp, so a triangle in several cells is tested once per query. */
    readonly stamp: Uint32Array;
    stampId: number;
}

/** A walker's physical state. Mutated in place by {@link stepWalker}. */
export interface WalkerState {
    x: number;
    /** Feet height. */
    y: number;
    z: number;
    /** Vertical velocity (u/s). */
    vy: number;
    grounded: boolean;
}

/** One frame's intent. */
export interface WalkerInput {
    /** Desired horizontal direction (world XZ); length > 1 is normalised, 0 = stand still. */
    dirX: number;
    dirZ: number;
    /** Ground speed (u/s) along that direction. */
    speed: number;
    /** Take off if grounded. */
    jump: boolean;
}

/** Body and physics tuning (see Constants/DebugWalk.ts). */
export interface WalkerParams {
    radius: number;
    height: number;
    stepHeight: number;
    snapDown: number;
    gravity: number;
    jumpSpeed: number;
}

const KEY_OFFSET = 1 << 15;
const cellKey = (ix: number, iz: number): number => (ix + KEY_OFFSET) * 65536 + (iz + KEY_OFFSET);

/** Contacts whose normal is flatter than this (horizontal part) are floors/ceilings: no push. */
const MIN_HORIZONTAL_NORMAL = 0.2;
/** Push-out passes per substep. */
const PUSH_ITERATIONS = 4;

/**
 * Buckets a triangle soup on an XZ grid.
 *
 * @param tris            world-space triangles, 9 floats each
 * @param cellSize        grid cell edge (u)
 * @param maxCellsPerTri  triangles covering more cells than this go to the always-checked list
 */
export function buildCollisionWorld(tris: Float32Array, cellSize: number, maxCellsPerTri = 4096): CollisionWorld {
    const triCount = Math.floor(tris.length / 9);
    const cells = new Map<number, number[]>();
    const big: number[] = [];
    for (let t = 0; t < triCount; t++) {
        const o = t * 9;
        const ix0 = Math.floor(Math.min(tris[o], tris[o + 3], tris[o + 6]) / cellSize);
        const ix1 = Math.floor(Math.max(tris[o], tris[o + 3], tris[o + 6]) / cellSize);
        const iz0 = Math.floor(Math.min(tris[o + 2], tris[o + 5], tris[o + 8]) / cellSize);
        const iz1 = Math.floor(Math.max(tris[o + 2], tris[o + 5], tris[o + 8]) / cellSize);
        if ((ix1 - ix0 + 1) * (iz1 - iz0 + 1) > maxCellsPerTri) {
            big.push(t);
            continue;
        }
        for (let ix = ix0; ix <= ix1; ix++) {
            for (let iz = iz0; iz <= iz1; iz++) {
                const k = cellKey(ix, iz);
                const list = cells.get(k);
                if (list) list.push(t);
                else cells.set(k, [t]);
            }
        }
    }
    return { tris, triCount, cellSize, cells, big, stamp: new Uint32Array(triCount), stampId: 0 };
}

/** Calls `fn` once for every triangle bucketed in the cells overlapping an XZ rectangle. */
function forEachTriIn(w: CollisionWorld, minX: number, minZ: number, maxX: number, maxZ: number, fn: (t: number) => void): void {
    w.stampId = (w.stampId + 1) >>> 0;
    if (w.stampId === 0) {
        w.stamp.fill(0);
        w.stampId = 1;
    }
    const id = w.stampId;
    for (const t of w.big) {
        w.stamp[t] = id;
        fn(t);
    }
    const ix0 = Math.floor(minX / w.cellSize), ix1 = Math.floor(maxX / w.cellSize);
    const iz0 = Math.floor(minZ / w.cellSize), iz1 = Math.floor(maxZ / w.cellSize);
    for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
            const list = w.cells.get(cellKey(ix, iz));
            if (!list) continue;
            for (const t of list) {
                if (w.stamp[t] === id) continue;
                w.stamp[t] = id;
                fn(t);
            }
        }
    }
}

/** Scratch output of {@link closestPointOnTriangle}. */
const cp = new Float64Array(3);

/** Closest point on triangle `o/9` to p, written to `cp` (Ericson, Real-Time Collision Detection §5.1.5). */
function closestPointOnTriangle(px: number, py: number, pz: number, T: Float32Array, o: number): void {
    const ax = T[o], ay = T[o + 1], az = T[o + 2];
    const bx = T[o + 3], by = T[o + 4], bz = T[o + 5];
    const cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) { cp[0] = ax; cp[1] = ay; cp[2] = az; return; }
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { cp[0] = bx; cp[1] = by; cp[2] = bz; return; }
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        cp[0] = ax + v * abx; cp[1] = ay + v * aby; cp[2] = az + v * abz; return;
    }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) { cp[0] = cx; cp[1] = cy; cp[2] = cz; return; }
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 / (d2 - d6);
        cp[0] = ax + w * acx; cp[1] = ay + w * acy; cp[2] = az + w * acz; return;
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        cp[0] = bx + w * (cx - bx); cp[1] = by + w * (cy - by); cp[2] = bz + w * (cz - bz); return;
    }
    const denom = 1 / (va + vb + vc);
    const v = vb * denom, w = vc * denom;
    cp[0] = ax + abx * v + acx * w; cp[1] = ay + aby * v + acy * w; cp[2] = az + abz * v + acz * w;
}

/**
 * Pushes a vertical stack of spheres (shared XZ, heights `centersY`) horizontally out of every
 * triangle they penetrate. Contacts with near-horizontal surfaces (floors, ceilings, overhang
 * undersides) are ignored — those are the ground probe's business.
 *
 * @returns the resolved XZ and whether anything was touched
 */
export function pushOut(
    w: CollisionWorld, x: number, z: number, centersY: readonly number[], radius: number,
): { x: number; z: number; hit: boolean } {
    const r2 = radius * radius;
    const T = w.tris;
    let hit = false;
    for (let iter = 0; iter < PUSH_ITERATIONS; iter++) {
        let moved = false;
        for (const cy of centersY) {
            forEachTriIn(w, x - radius, z - radius, x + radius, z + radius, (t) => {
                const o = t * 9;
                // cheap AABB reject against the sphere
                if (Math.min(T[o + 1], T[o + 4], T[o + 7]) > cy + radius || Math.max(T[o + 1], T[o + 4], T[o + 7]) < cy - radius) return;
                if (Math.min(T[o], T[o + 3], T[o + 6]) > x + radius || Math.max(T[o], T[o + 3], T[o + 6]) < x - radius) return;
                if (Math.min(T[o + 2], T[o + 5], T[o + 8]) > z + radius || Math.max(T[o + 2], T[o + 5], T[o + 8]) < z - radius) return;
                closestPointOnTriangle(x, cy, z, T, o);
                let nx = x - cp[0], ny = cy - cp[1], nz = z - cp[2];
                const d2 = nx * nx + ny * ny + nz * nz;
                if (d2 >= r2) return;
                let dist = Math.sqrt(d2);
                if (dist < 1e-6) {
                    // centre on the surface: push along the face normal
                    const ux = T[o + 3] - T[o], uy = T[o + 4] - T[o + 1], uz = T[o + 5] - T[o + 2];
                    const vx = T[o + 6] - T[o], vy = T[o + 7] - T[o + 1], vz = T[o + 8] - T[o + 2];
                    nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
                    const len = Math.hypot(nx, ny, nz);
                    if (len < 1e-12) return;
                    nx /= len; ny /= len; nz /= len;
                    dist = 0;
                } else {
                    nx /= dist; ny /= dist; nz /= dist;
                }
                const h = Math.hypot(nx, nz);
                if (h < MIN_HORIZONTAL_NORMAL) return;
                const pen = radius - dist;
                x += (nx / h) * pen;
                z += (nz / h) * pen;
                hit = true;
                moved = true;
            });
        }
        if (!moved) break;
    }
    return { x, z, hit };
}

/**
 * Height of the highest surface directly below (x, fromY, z) — a vertical probe.
 *
 * @returns that surface's y, or null when nothing lies below
 */
export function groundAt(w: CollisionWorld, x: number, z: number, fromY: number): number | null {
    const T = w.tris;
    let best: number | null = null;
    forEachTriIn(w, x, z, x, z, (t) => {
        const o = t * 9;
        const ax = T[o], az = T[o + 2];
        const v0x = T[o + 3] - ax, v0z = T[o + 5] - az;
        const v1x = T[o + 6] - ax, v1z = T[o + 8] - az;
        const den = v0x * v1z - v1x * v0z;
        if (Math.abs(den) < 1e-9) return; // vertical face — no area seen from above
        const v2x = x - ax, v2z = z - az;
        const u = (v2x * v1z - v1x * v2z) / den;
        const v = (v0x * v2z - v2x * v0z) / den;
        const eps = -1e-6;
        if (u < eps || v < eps || u + v > 1 - eps) return;
        const y = T[o + 1] + u * (T[o + 4] - T[o + 1]) + v * (T[o + 7] - T[o + 1]);
        if (y <= fromY && (best === null || y > best)) best = y;
    });
    return best;
}

/**
 * Distance along a ray to the nearest triangle (either face), within `maxDist`.
 *
 * @param dx/dy/dz  unit direction
 * @returns the hit distance, or null for no hit
 */
export function raycast(
    w: CollisionWorld, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number,
): number | null {
    const T = w.tris;
    let best: number | null = null;
    const ex = ox + dx * maxDist, ez = oz + dz * maxDist;
    forEachTriIn(w, Math.min(ox, ex), Math.min(oz, ez), Math.max(ox, ex), Math.max(oz, ez), (t) => {
        // Möller–Trumbore, double-sided
        const o = t * 9;
        const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2];
        const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) return;
        const inv = 1 / det;
        const sx = ox - T[o], sy = oy - T[o + 1], sz = oz - T[o + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) return;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) return;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d >= 0 && d <= maxDist && (best === null || d < best)) best = d;
    });
    return best;
}

/** Sphere centre heights of the walker's capsule: bottom sphere clears the step height. */
export function capsuleCentres(feetY: number, p: Pick<WalkerParams, 'radius' | 'height' | 'stepHeight'>): number[] {
    const lo = feetY + p.stepHeight + p.radius;
    const hi = feetY + p.height - p.radius;
    return hi <= lo ? [lo] : [lo, (lo + hi) / 2, hi];
}

/**
 * Advances a walker one frame: horizontal move in substeps of at most half a radius (so it can
 * never tunnel through a wall), wall push-out after each, then step-up / snap-down / gravity
 * against the ground probe.
 */
export function stepWalker(w: CollisionWorld, s: WalkerState, input: WalkerInput, dt: number, p: WalkerParams): void {
    let dirX = input.dirX, dirZ = input.dirZ;
    const len = Math.hypot(dirX, dirZ);
    if (len > 1) { dirX /= len; dirZ /= len; }
    const moveX = dirX * input.speed * dt, moveZ = dirZ * input.speed * dt;
    const steps = Math.max(1, Math.ceil(Math.hypot(moveX, moveZ) / (p.radius * 0.5)));
    const stepX = moveX / steps, stepZ = moveZ / steps;
    const centres = capsuleCentres(s.y, p);
    for (let i = 0; i < steps; i++) {
        const r = pushOut(w, s.x + stepX, s.z + stepZ, centres, p.radius);
        s.x = r.x;
        s.z = r.z;
    }

    if (s.grounded && input.jump) {
        s.vy = p.jumpSpeed;
        s.grounded = false;
    }
    const ground = groundAt(w, s.x, s.z, s.y + p.stepHeight);
    if (s.grounded) {
        if (ground !== null && s.y - ground <= p.snapDown) {
            s.y = ground; // step up a kerb, or follow it down
            s.vy = 0;
            return;
        }
        s.grounded = false;
    }
    s.vy -= p.gravity * dt;
    const ny = s.y + s.vy * dt;
    if (ground !== null && s.vy <= 0 && ny <= ground) {
        s.y = ground;
        s.vy = 0;
        s.grounded = true;
    } else {
        s.y = ny;
    }
}
