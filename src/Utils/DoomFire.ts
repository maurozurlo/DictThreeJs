/**
 * Doom fire — a cellular heat spread (Fabien Sanglard's write-up of the PSX Doom title fire).
 * Pure: the grid, the tick and the palette mapping take everything they need as arguments, so
 * the burning-barrel renderer (src/3d/DoomFire.ts) and the unit tests drive the same code.
 *
 * Grid layout: row 0 is the base (where heat is injected), row height-1 the tip.
 */
import type { DoomFireSimConfig } from '../Constants/DoomFire';

/** A heat grid. `heat[y * width + x]`, 0..config.maxHeat. `gust` = the base is lit this tick. */
export interface FireGrid {
    width: number;
    height: number;
    heat: Uint8Array;
    gust: boolean;
}

/** A cosmetic random source returning [0, 1). */
export type FireRng = () => number;

/** Small seeded PRNG (mulberry32) — cosmetic only, keeps the fire off the game's seeded cursor. */
export function fireRng(seed: number): FireRng {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** An all-cold grid with its base lit. */
export function createFireGrid(width: number, height: number): FireGrid {
    return { width, height, heat: new Uint8Array(width * height), gust: true };
}

/**
 * Base heat profile at column x: 1 across the middle, tapering linearly to 0 over `edge` of
 * the width at each side (measured from cell centres). edge 0 = flat.
 */
export function baseProfile(x: number, width: number, edge: number): number {
    if (edge <= 0) return 1;
    const d = Math.min(x + 0.5, width - x - 0.5) / width;
    return Math.min(1, d / edge);
}

/**
 * Re-light the base row. The gust state flips first (off → on with gustOnChance, on → off with
 * gustOffChance); while lit each cell gets maxHeat × baseProfile minus 0..baseFlicker, else 0.
 */
export function igniteBase(grid: FireGrid, cfg: DoomFireSimConfig, rng: FireRng): void {
    if (grid.gust) {
        if (cfg.gustOffChance > 0 && rng() < cfg.gustOffChance) grid.gust = false;
    } else if (cfg.gustOnChance >= 1 || rng() < cfg.gustOnChance) {
        grid.gust = true;
    }
    for (let x = 0; x < grid.width; x++) {
        if (!grid.gust) {
            grid.heat[x] = 0;
            continue;
        }
        const flicker = cfg.baseFlicker > 0 ? Math.floor(rng() * (cfg.baseFlicker + 1)) : 0;
        grid.heat[x] = Math.max(0, Math.round(cfg.maxHeat * baseProfile(x, grid.width, cfg.baseEdge)) - flicker);
    }
}

/**
 * One tick: every cell above the base takes the heat of the cell below it, landing
 * `drift - r` columns over (r uniform 0..spread, wrapping around the row) and losing
 * 0..decayMax heat. Cold cells carry straight up. Rows are processed tip → base so each row
 * is read before this tick overwrites it — heat climbs exactly one row per tick.
 */
export function stepFire(grid: FireGrid, cfg: DoomFireSimConfig, rng: FireRng): void {
    const { width, height, heat } = grid;
    for (let y = height - 1; y >= 1; y--) {
        const below = (y - 1) * width;
        const row = y * width;
        for (let x = 0; x < width; x++) {
            const h = heat[below + x];
            if (h === 0) {
                heat[row + x] = 0;
                continue;
            }
            const r = Math.floor(rng() * (cfg.spread + 1));
            const dx = (((x - r + cfg.drift) % width) + width) % width;
            const decay = Math.floor(rng() * (cfg.decayMax + 1));
            heat[row + dx] = h > decay ? h - decay : 0;
        }
    }
}

/** Linear sRGB-space gradient palette from `from` (index 0, cold) to `to` (last, hot). */
export function gradientPalette(
    from: readonly [number, number, number], to: readonly [number, number, number], size: number,
): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (let i = 0; i < size; i++) {
        const t = size === 1 ? 1 : i / (size - 1);
        out.push([0, 1, 2].map((c) => Math.round(from[c] + (to[c] - from[c]) * t)) as [number, number, number]);
    }
    return out;
}

/** Palette index for a heat value: round(heat / maxHeat × (len − 1)), clamped. */
export function paletteIndex(heat: number, maxHeat: number, paletteLength: number): number {
    const i = Math.round((heat / maxHeat) * (paletteLength - 1));
    return Math.min(paletteLength - 1, Math.max(0, i));
}

/**
 * Write the grid as RGBA8 (row 0 first, i.e. v = 0 is the base): palette colour, alpha 255
 * from alphaMinHeat up and 0 below it.
 */
export function writeFireRgba(
    grid: FireGrid, cfg: DoomFireSimConfig,
    palette: readonly (readonly [number, number, number])[], out: Uint8Array,
): void {
    const n = grid.width * grid.height;
    for (let i = 0; i < n; i++) {
        const h = grid.heat[i];
        const [r, g, b] = palette[paletteIndex(h, cfg.maxHeat, palette.length)];
        const o = i * 4;
        out[o] = r;
        out[o + 1] = g;
        out[o + 2] = b;
        out[o + 3] = h >= cfg.alphaMinHeat ? 255 : 0;
    }
}
