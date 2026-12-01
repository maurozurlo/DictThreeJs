/**
 * Burning-barrel fire & smoke — the classic "Doom fire" cellular heat spread (each tick every
 * cell copies the cell below it into a horizontally jittered spot, minus a random decay),
 * mapped through a palette onto the barrel's flame and smoke cards. One shared simulation per
 * kind drives every barrel; instances differ by a horizontal shift / mirror of the sample.
 *
 * The cards keep their GLB UVs: the fire material's UV regions below tell flame cards, the
 * smoke card and the ground-debris card apart (env_trashcan_burning_fire.png atlas, glTF UVs,
 * v = 0 at the image top).
 */

/** Materials (by name) whose flame / smoke cards are driven by the sims. */
export const DOOM_FIRE_MATERIALS: readonly string[] = ['env_trashcan_burning_fire'];

/** Simulation ticks per second — low on purpose, it reads as chunky pixel-art animation. */
export const DOOM_FIRE_TICK_HZ = 24;
/** Never run more than this many catch-up ticks in one frame (tab was hidden, long hitch). */
export const DOOM_FIRE_MAX_TICKS_PER_FRAME = 4;

/** Parameters for one heat grid. Heat runs 0..maxHeat; row 0 is the base (hottest). */
export interface DoomFireSimConfig {
    /** Grid columns — matches the card's texel width in the original atlas. */
    width: number;
    /** Grid rows (base → tip). */
    height: number;
    /** Heat of a fully lit base cell. */
    maxHeat: number;
    /** Heat lost per row is uniform in 0..decayMax (mean decayMax / 2). */
    decayMax: number;
    /** Horizontal jitter: a cell lands `drift - r` columns over, r uniform 0..spread (spread 2 + drift 1 = symmetric). */
    spread: number;
    /** Column offset added to the jitter (classic Doom: spread 3, drift 1 → leans left). */
    drift: number;
    /** Base heat tapers linearly to 0 over this fraction of the width at each edge (0.5 = triangle). */
    baseEdge: number;
    /** Each lit base cell loses 0..baseFlicker heat per tick. */
    baseFlicker: number;
    /** Gusts: per tick, chance an unlit base relights / a lit base goes out (1 / 0 = steady flame). */
    gustOnChance: number;
    gustOffChance: number;
    /** Cells cooler than this are fully transparent (cutout). */
    alphaMinHeat: number;
}

/** Flame cards: 24×48 texels, a steady tongue that burns out around three-quarters up the card. */
export const DOOM_FLAME_SIM: DoomFireSimConfig = {
    width: 24, height: 48, maxHeat: 36, decayMax: 2, spread: 2, drift: 1,
    baseEdge: 0.35, baseFlicker: 6, gustOnChance: 1, gustOffChance: 0, alphaMinHeat: 5,
};

/** Smoke card: 16×64 texels, slow decay and a gusting base so it rises in puffs. */
export const DOOM_SMOKE_SIM: DoomFireSimConfig = {
    width: 16, height: 64, maxHeat: 80, decayMax: 1, spread: 2, drift: 1,
    baseEdge: 0.3, baseFlicker: 6, gustOnChance: 0.1, gustOffChance: 0.07, alphaMinHeat: 10,
};

/**
 * The PSX Doom fire palette, cold → hot (37 entries, sRGB). Heat h maps to entry
 * round(h / maxHeat × 36).
 */
export const DOOM_FLAME_PALETTE: readonly (readonly [number, number, number])[] = [
    [0x07, 0x07, 0x07], [0x1f, 0x07, 0x07], [0x2f, 0x0f, 0x07], [0x47, 0x0f, 0x07], [0x57, 0x17, 0x07],
    [0x67, 0x1f, 0x07], [0x77, 0x1f, 0x07], [0x8f, 0x27, 0x07], [0x9f, 0x2f, 0x07], [0xaf, 0x3f, 0x07],
    [0xbf, 0x47, 0x07], [0xc7, 0x47, 0x07], [0xdf, 0x4f, 0x07], [0xdf, 0x57, 0x07], [0xdf, 0x57, 0x07],
    [0xd7, 0x5f, 0x07], [0xd7, 0x5f, 0x07], [0xd7, 0x67, 0x0f], [0xcf, 0x6f, 0x0f], [0xcf, 0x77, 0x0f],
    [0xcf, 0x7f, 0x0f], [0xcf, 0x87, 0x17], [0xc7, 0x87, 0x17], [0xc7, 0x8f, 0x17], [0xc7, 0x97, 0x1f],
    [0xbf, 0x9f, 0x1f], [0xbf, 0x9f, 0x1f], [0xbf, 0xa7, 0x27], [0xbf, 0xa7, 0x27], [0xbf, 0xaf, 0x2f],
    [0xb7, 0xaf, 0x2f], [0xb7, 0xb7, 0x2f], [0xb7, 0xb7, 0x37], [0xcf, 0xcf, 0x6f], [0xdf, 0xdf, 0x9f],
    [0xef, 0xef, 0xc7], [0xff, 0xff, 0xff],
];

/** Smoke palette endpoints (sRGB): thin cool smoke at the tip → dense dark smoke over the fire. */
export const DOOM_SMOKE_COLD: readonly [number, number, number] = [0x8a, 0x86, 0x80];
export const DOOM_SMOKE_HOT: readonly [number, number, number] = [0x3e, 0x3a, 0x36];
/** Smoke palette length. */
export const DOOM_SMOKE_PALETTE_SIZE = 16;

/** Fire-atlas UV regions (glTF UVs, v = 0 at the image top). */
export const DOOM_FIRE_ATLAS = {
    /** Smoke card: u ≥ smokeU0; v runs smokeVBase (bottom of the card) → smokeVTip (top). */
    smokeU0: 0.75, smokeU1: 0.995, smokeVBase: 0.995, smokeVTip: 0.005,
    /** Flame cards: v ≥ flameVTip (above is the debris strip); two tiles split at flameSplitU. */
    flameVTip: 0.25, flameVBase: 0.995,
    flameTileA: [0.005, 0.37] as const,
    flameTileB: [0.38, 0.745] as const,
};

/** Smoke card sway at its top (model units, pre-placement scale), and its period (s). */
export const DOOM_SMOKE_SWAY = 0.6;
export const DOOM_SMOKE_SWAY_PERIOD = 4.5;
/** Flames render unlit (self-lit): 1 = pure palette colour, 0 = lit like the rest of the barrel. */
export const DOOM_FLAME_GLOW = 1;
