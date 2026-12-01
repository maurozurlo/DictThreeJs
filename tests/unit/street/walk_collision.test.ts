import { describe, expect, it } from 'vitest';
import {
    buildCollisionWorld, capsuleCentres, groundAt, pushOut, raycast, stepWalker,
    type WalkerParams, type WalkerState,
} from '../../../src/Utils/WalkCollision';

type V3 = [number, number, number];

/** Two triangles for a quad a-b-c-d. */
const quad = (a: V3, b: V3, c: V3, d: V3): number[] => [...a, ...b, ...c, ...a, ...c, ...d];

/** Flat floor at height y over [-s, s]². */
const floor = (y: number, s = 50): number[] => quad([-s, y, -s], [s, y, -s], [s, y, s], [-s, y, s]);

/** Closed axis-aligned box (12 triangles). */
function box(min: V3, max: V3): number[] {
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    return [
        ...quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]), // -z
        ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]), // +z
        ...quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]), // -x
        ...quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]), // +x
        ...quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]), // top
        ...quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]), // bottom
    ];
}

const world = (...parts: number[][]) => buildCollisionWorld(new Float32Array(parts.flat()), 4);

const PARAMS: WalkerParams = { radius: 1, height: 6, stepHeight: 1, snapDown: 0.5, gravity: 30, jumpSpeed: 10 };
const DT = 1 / 60;
const standing = (x: number, y: number, z: number): WalkerState => ({ x, y, z, vy: 0, grounded: true });

describe('groundAt', () => {
    it('test_ground_probe_returns_highest_surface_below_origin', () => {
        const w = world(floor(0), box([-2, 0, -2], [2, 0.5, 2]));
        expect(groundAt(w, 0, 0, 10)).toBeCloseTo(0.5);
        expect(groundAt(w, 10, 10, 10)).toBeCloseTo(0);
        // origin below the box top: only the floor counts
        expect(groundAt(w, 0, 0, 0.2)).toBeCloseTo(0);
    });

    it('test_ground_probe_returns_null_off_the_map', () => {
        const w = world(floor(0, 10));
        expect(groundAt(w, 30, 0, 10)).toBeNull();
    });
});

describe('raycast', () => {
    it('test_ray_reports_distance_to_nearest_face', () => {
        const w = world(box([5, 0, -5], [6, 10, 5]));
        expect(raycast(w, 0, 2, 0, 1, 0, 0, 100)).toBeCloseTo(5);
        expect(raycast(w, 0, 2, 0, -1, 0, 0, 100)).toBeNull();
        expect(raycast(w, 0, 2, 0, 1, 0, 0, 3)).toBeNull(); // beyond maxDist
    });
});

describe('pushOut', () => {
    it('test_sphere_overlapping_wall_is_pushed_to_radius_distance', () => {
        const w = world(box([2, 0, -10], [4, 10, 10]));
        const r = pushOut(w, 1.5, 0, [3], 1);
        expect(r.hit).toBe(true);
        expect(r.x).toBeCloseTo(1);
        expect(r.z).toBeCloseTo(0);
    });

    it('test_floor_contact_never_pushes_horizontally', () => {
        const w = world(floor(0));
        const r = pushOut(w, 3, 3, [0.5], 1);
        expect(r.hit).toBe(false);
        expect([r.x, r.z]).toEqual([3, 3]);
    });
});

describe('stepWalker', () => {
    it('test_walker_is_stopped_by_a_wall', () => {
        const w = world(floor(0), box([5, 0, -10], [6, 10, 10]));
        const s = standing(0, 0, 0);
        for (let i = 0; i < 240; i++) stepWalker(w, s, { dirX: 1, dirZ: 0, speed: 10, jump: false }, DT, PARAMS);
        expect(s.x).toBeLessThanOrEqual(4 + 1e-3);
        expect(s.x).toBeGreaterThan(3.9);
    });

    it('test_fast_walker_never_tunnels_through_a_thin_wall', () => {
        const w = world(floor(0), box([5, 0, -10], [5.05, 10, 10]));
        const s = standing(0, 0, 0);
        for (let i = 0; i < 10; i++) stepWalker(w, s, { dirX: 1, dirZ: 0, speed: 600, jump: false }, DT, PARAMS);
        expect(s.x).toBeLessThan(5);
    });

    it('test_walker_slides_along_a_wall_hit_at_an_angle', () => {
        const w = world(floor(0), box([5, 0, -100], [6, 10, 100]));
        const s = standing(3, 0, 0);
        for (let i = 0; i < 60; i++) stepWalker(w, s, { dirX: 1, dirZ: 1, speed: 10, jump: false }, DT, PARAMS);
        expect(s.x).toBeLessThanOrEqual(4 + 1e-3);
        expect(s.z).toBeGreaterThan(5); // kept moving along the wall
    });

    it('test_walker_steps_up_a_kerb_but_not_a_wall', () => {
        const kerb = world(floor(0), box([3, 0, -10], [20, 0.25, 10]));
        const a = standing(0, 0, 0);
        for (let i = 0; i < 60; i++) stepWalker(kerb, a, { dirX: 1, dirZ: 0, speed: 10, jump: false }, DT, PARAMS);
        expect(a.x).toBeGreaterThan(5);
        expect(a.y).toBeCloseTo(0.25);

        const ledge = world(floor(0), box([3, 0, -10], [20, 2, 10]));
        const b = standing(0, 0, 0);
        for (let i = 0; i < 60; i++) stepWalker(ledge, b, { dirX: 1, dirZ: 0, speed: 10, jump: false }, DT, PARAMS);
        expect(b.x).toBeLessThanOrEqual(2 + 1e-3);
        expect(b.y).toBeCloseTo(0);
    });

    it('test_walker_falls_off_a_ledge_and_lands', () => {
        const w = world(floor(0), box([-10, 0, -10], [2, 3, 10]));
        const s = standing(0, 3, 0);
        for (let i = 0; i < 30; i++) stepWalker(w, s, { dirX: 1, dirZ: 0, speed: 10, jump: false }, DT, PARAMS);
        for (let i = 0; i < 60; i++) stepWalker(w, s, { dirX: 0, dirZ: 0, speed: 0, jump: false }, DT, PARAMS);
        expect(s.grounded).toBe(true);
        expect(s.y).toBeCloseTo(0);
    });

    it('test_jump_leaves_the_ground_and_returns', () => {
        const w = world(floor(0));
        const s = standing(0, 0, 0);
        stepWalker(w, s, { dirX: 0, dirZ: 0, speed: 0, jump: true }, DT, PARAMS);
        expect(s.grounded).toBe(false);
        expect(s.y).toBeGreaterThan(0);
        for (let i = 0; i < 120; i++) stepWalker(w, s, { dirX: 0, dirZ: 0, speed: 0, jump: false }, DT, PARAMS);
        expect(s.grounded).toBe(true);
        expect(s.y).toBeCloseTo(0);
    });

    it('test_overhang_above_head_height_does_not_block', () => {
        // an awning slab from 7 to 8 high — clear of the 6-high capsule
        const w = world(floor(0), box([3, 7, -10], [20, 8, 10]));
        const s = standing(0, 0, 0);
        for (let i = 0; i < 60; i++) stepWalker(w, s, { dirX: 1, dirZ: 0, speed: 10, jump: false }, DT, PARAMS);
        expect(s.x).toBeGreaterThan(5);
    });
});

describe('capsuleCentres', () => {
    it('test_capsule_spheres_span_step_height_to_head', () => {
        const c = capsuleCentres(0, PARAMS);
        expect(c[0]).toBeCloseTo(PARAMS.stepHeight + PARAMS.radius);
        expect(c[c.length - 1]).toBeCloseTo(PARAMS.height - PARAMS.radius);
    });
});
