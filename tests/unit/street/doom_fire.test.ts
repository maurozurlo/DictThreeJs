import { describe, expect, it } from 'vitest';
import {
    baseProfile, createFireGrid, fireRng, gradientPalette, igniteBase, paletteIndex, stepFire, writeFireRgba,
} from '../../../src/Utils/DoomFire';
import {
    DOOM_FLAME_PALETTE, DOOM_FLAME_SIM, DOOM_SMOKE_SIM, type DoomFireSimConfig,
} from '../../../src/Constants/DoomFire';

const cfg = (over: Partial<DoomFireSimConfig> = {}): DoomFireSimConfig => ({ ...DOOM_FLAME_SIM, ...over });

/** Runs `ticks` ignite+step ticks on a fresh grid. */
function burn(c: DoomFireSimConfig, ticks: number, seed = 7) {
    const grid = createFireGrid(c.width, c.height);
    const rng = fireRng(seed);
    for (let i = 0; i < ticks; i++) {
        igniteBase(grid, c, rng);
        stepFire(grid, c, rng);
    }
    return grid;
}

const rowMax = (g: ReturnType<typeof createFireGrid>, y: number) =>
    Math.max(...g.heat.subarray(y * g.width, (y + 1) * g.width));

describe('doom fire', () => {
    it('test_fire_rng_same_seed_same_sequence', () => {
        const a = fireRng(42), b = fireRng(42);
        const xs = Array.from({ length: 20 }, () => a());
        expect(Array.from({ length: 20 }, () => b())).toEqual(xs);
        expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    });

    it('test_base_profile_flat_middle_tapered_edges', () => {
        // Arrange / Act / Assert: edge 0.25 on a 8-wide row → cells 0..1 and 6..7 taper.
        expect(baseProfile(0, 8, 0.25)).toBeCloseTo(0.25);
        expect(baseProfile(1, 8, 0.25)).toBeCloseTo(0.75);
        expect(baseProfile(3, 8, 0.25)).toBe(1);
        expect(baseProfile(7, 8, 0.25)).toBeCloseTo(0.25);
        expect(baseProfile(0, 8, 0)).toBe(1);
    });

    it('test_ignite_base_steady_flame_lights_middle_at_max_heat', () => {
        // Arrange: no edge taper, no flicker, steady gust.
        const c = cfg({ width: 8, height: 4, baseEdge: 0, baseFlicker: 0, gustOnChance: 1, gustOffChance: 0 });
        const g = createFireGrid(8, 4);
        // Act
        igniteBase(g, c, () => 0.5);
        // Assert
        expect(Array.from(g.heat.subarray(0, 8))).toEqual(new Array(8).fill(c.maxHeat));
        expect(rowMax(g, 1)).toBe(0);
    });

    it('test_ignite_base_gust_goes_out_and_relights', () => {
        // Arrange
        const c = cfg({ width: 4, height: 2, baseEdge: 0, baseFlicker: 0, gustOnChance: 0.5, gustOffChance: 0.5 });
        const g = createFireGrid(4, 2);
        // Act: first draw 0.1 < off chance → out; second 0.9 ≥ on chance → stays out; third 0.1 → relit.
        const draws = [0.1, 0.9, 0.1];
        igniteBase(g, c, () => draws.shift()!);
        const out1 = Array.from(g.heat.subarray(0, 4));
        igniteBase(g, c, () => draws.shift()!);
        const out2 = Array.from(g.heat.subarray(0, 4));
        igniteBase(g, c, () => draws.shift()!);
        // Assert
        expect(out1).toEqual([0, 0, 0, 0]);
        expect(out2).toEqual([0, 0, 0, 0]);
        expect(g.gust).toBe(true);
        expect(Array.from(g.heat.subarray(0, 4))).toEqual(new Array(4).fill(c.maxHeat));
    });

    it('test_ignite_base_flicker_lowers_heat_up_to_base_flicker', () => {
        const c = cfg({ width: 2, height: 2, baseEdge: 0, baseFlicker: 4 });
        const g = createFireGrid(2, 2);
        igniteBase(g, c, () => 0.999);
        expect(Array.from(g.heat.subarray(0, 2))).toEqual([c.maxHeat - 4, c.maxHeat - 4]);
    });

    it('test_step_heat_climbs_one_row_per_tick', () => {
        const c = cfg({ width: 6, height: 10, baseEdge: 0, baseFlicker: 0, decayMax: 1 });
        const g = createFireGrid(6, 10);
        const rng = fireRng(1);
        igniteBase(g, c, rng);
        for (let t = 1; t <= 4; t++) {
            stepFire(g, c, rng);
            expect(rowMax(g, t)).toBeGreaterThan(0);
            expect(rowMax(g, t + 1)).toBe(0);
        }
    });

    it('test_step_no_decay_no_jitter_copies_straight_up', () => {
        // r = 0 and drift 0 → straight up; decayMax 0 → no heat loss.
        const c = cfg({ width: 3, height: 3, decayMax: 0, spread: 0, drift: 0 });
        const g = createFireGrid(3, 3);
        g.heat.set([5, 9, 2]);
        stepFire(g, c, () => 0);
        stepFire(g, c, () => 0);
        expect(Array.from(g.heat)).toEqual([5, 9, 2, 5, 9, 2, 5, 9, 2]);
    });

    it('test_step_jitter_wraps_within_the_row', () => {
        // r = spread (rng → just under 1) with drift 0 shifts one column left; x = 0 wraps to the end.
        const c = cfg({ width: 3, height: 2, decayMax: 0, spread: 1, drift: 0 });
        const g = createFireGrid(3, 2);
        g.heat.set([7, 8, 9]);
        stepFire(g, c, () => 0.999);
        expect(Array.from(g.heat.subarray(3))).toEqual([8, 9, 7]);
    });

    it('test_step_heat_never_goes_negative_or_rises', () => {
        const g = burn(DOOM_FLAME_SIM, 200);
        for (let y = 1; y < g.height; y++) {
            expect(rowMax(g, y)).toBeLessThanOrEqual(DOOM_FLAME_SIM.maxHeat);
        }
        expect(Math.min(...g.heat)).toBeGreaterThanOrEqual(0);
    });

    it('test_flame_burns_out_before_the_card_tip', () => {
        // Tuning check: mean decay 1/row → the flame dies out within the grid (no flat top).
        const g = burn(DOOM_FLAME_SIM, 300);
        expect(rowMax(g, g.height - 1)).toBe(0);
        expect(rowMax(g, Math.floor(g.height / 3))).toBeGreaterThan(DOOM_FLAME_SIM.alphaMinHeat);
    });

    it('test_flame_tapers_toward_card_edges', () => {
        // The base profile keeps the edge columns cooler than the centre column.
        const g = burn(DOOM_FLAME_SIM, 300);
        const col = (x: number) => { let t = 0; for (let y = 0; y < 4; y++) t += g.heat[y * g.width + x]; return t; };
        expect(col(0)).toBeLessThan(col(g.width / 2));
    });

    it('test_smoke_puffs_reach_the_upper_card', () => {
        // Over a few seconds of ticks, visible smoke shows up in the top quarter of the card.
        const c = DOOM_SMOKE_SIM;
        const g = createFireGrid(c.width, c.height);
        const rng = fireRng(11);
        let reached = false;
        for (let t = 0; t < 240 && !reached; t++) {
            igniteBase(g, c, rng);
            stepFire(g, c, rng);
            for (let y = Math.floor(c.height * 0.75); y < c.height; y++) if (rowMax(g, y) >= c.alphaMinHeat) reached = true;
        }
        expect(reached).toBe(true);
    });

    it('test_palette_index_maps_ends_and_clamps', () => {
        expect(paletteIndex(0, 36, 37)).toBe(0);
        expect(paletteIndex(36, 36, 37)).toBe(36);
        expect(paletteIndex(18, 36, 16)).toBe(8);
        expect(paletteIndex(99, 36, 37)).toBe(36);
    });

    it('test_gradient_palette_runs_cold_to_hot', () => {
        const p = gradientPalette([0, 0, 0], [100, 50, 10], 3);
        expect(p).toEqual([[0, 0, 0], [50, 25, 5], [100, 50, 10]]);
    });

    it('test_write_rgba_cutout_below_alpha_min_heat', () => {
        const c = cfg({ width: 3, height: 1, alphaMinHeat: 3 });
        const g = createFireGrid(3, 1);
        g.heat.set([0, 2, 36]);
        const out = new Uint8Array(12);
        writeFireRgba(g, c, DOOM_FLAME_PALETTE, out);
        expect(out[3]).toBe(0);
        expect(out[7]).toBe(0);
        expect(Array.from(out.subarray(8, 12))).toEqual([0xff, 0xff, 0xff, 255]);
    });

    it('test_flame_palette_has_doom_37_entries', () => {
        expect(DOOM_FLAME_PALETTE).toHaveLength(37);
        expect(DOOM_FLAME_PALETTE[36]).toEqual([0xff, 0xff, 0xff]);
    });
});
