/**
 * Burning-barrel fire & smoke, rendered with the Doom fire sim (src/Utils/DoomFire.ts).
 *
 * Two shared simulations (flames, smoke) tick at DOOM_FIRE_TICK_HZ into RGBA DataTextures.
 * `applyDoomFire` patches a barrel's fire material so its flame cards sample the flame sim and
 * its smoke card samples the smoke sim (the ground-debris card keeps the atlas texture), with
 * the flames drawn self-lit and exempt from the tier screen grade (SCREEN_GRADE_EXEMPT_ALPHA),
 * and the smoke card swaying at its top. Every barrel shares the
 * same two textures; each instance samples them shifted / mirrored so neighbours differ.
 * `DoomFireDriver` (mounted once in StreetView) advances the sims and the shared clock.
 */
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
    DOOM_FIRE_ATLAS, DOOM_FIRE_MAX_TICKS_PER_FRAME, DOOM_FIRE_TICK_HZ, DOOM_FLAME_GLOW, DOOM_FLAME_PALETTE,
    DOOM_FLAME_SIM, DOOM_SMOKE_COLD, DOOM_SMOKE_HOT, DOOM_SMOKE_PALETTE_SIZE, DOOM_SMOKE_SIM, DOOM_SMOKE_SWAY,
    DOOM_SMOKE_SWAY_PERIOD, type DoomFireSimConfig,
} from '../Constants/DoomFire';
import { SCREEN_GRADE_EXEMPT_ALPHA } from '../Constants/ScreenGrade';
import {
    createFireGrid, fireRng, gradientPalette, igniteBase, stepFire, writeFireRgba, type FireGrid, type FireRng,
} from '../Utils/DoomFire';

interface FireSim {
    cfg: DoomFireSimConfig;
    grid: FireGrid;
    palette: readonly (readonly [number, number, number])[];
    rng: FireRng;
    rgba: Uint8Array;
    tex: THREE.DataTexture;
}

function createSim(cfg: DoomFireSimConfig, palette: FireSim['palette'], seed: number): FireSim {
    const grid = createFireGrid(cfg.width, cfg.height);
    const rgba = new Uint8Array(cfg.width * cfg.height * 4);
    const tex = new THREE.DataTexture(rgba, cfg.width, cfg.height, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.wrapS = THREE.RepeatWrapping; // instances sample with a horizontal shift
    tex.wrapT = THREE.ClampToEdgeWrapping;
    const sim: FireSim = { cfg, grid, palette, rng: fireRng(seed), rgba, tex };
    // Pre-warm: burn long enough for heat to reach the tip, so a barrel never pops in cold.
    for (let i = 0; i < cfg.height * 2; i++) tickSim(sim);
    publish(sim);
    return sim;
}

function tickSim(sim: FireSim): void {
    igniteBase(sim.grid, sim.cfg, sim.rng);
    stepFire(sim.grid, sim.cfg, sim.rng);
}

function publish(sim: FireSim): void {
    writeFireRgba(sim.grid, sim.cfg, sim.palette, sim.rgba);
    sim.tex.needsUpdate = true;
}

let sims: { flame: FireSim; smoke: FireSim } | null = null;

/** The two shared sims, created on first use. */
function getSims(): { flame: FireSim; smoke: FireSim } {
    sims ??= {
        flame: createSim(DOOM_FLAME_SIM, DOOM_FLAME_PALETTE, 0x0d00f17e),
        smoke: createSim(DOOM_SMOKE_SIM, gradientPalette(DOOM_SMOKE_COLD, DOOM_SMOKE_HOT, DOOM_SMOKE_PALETTE_SIZE), 0x5e0c0e),
    };
    return sims;
}

/** Shared clock (s) for every patched fire material. */
const doomTime = { value: 0 };

/** Advances the fire sims at a fixed tick rate. Mount once wherever barrels can be on screen. */
export function DoomFireDriver(): null {
    const acc = useRef(0);
    useFrame((_, delta) => {
        const { flame, smoke } = getSims();
        doomTime.value += delta;
        acc.current += delta;
        const step = 1 / DOOM_FIRE_TICK_HZ;
        let ticks = 0;
        while (acc.current >= step && ticks < DOOM_FIRE_MAX_TICKS_PER_FRAME) {
            acc.current -= step;
            tickSim(flame);
            tickSim(smoke);
            ticks++;
        }
        if (ticks === DOOM_FIRE_MAX_TICKS_PER_FRAME) acc.current = 0; // drop the backlog after a hitch
        if (ticks > 0) {
            publish(flame);
            publish(smoke);
        }
    });
    return null;
}

const f = (n: number): string => n.toFixed(4);

const A = DOOM_FIRE_ATLAS;

const VERTEX_SWAY = /* glsl */`
#include <begin_vertex>
if (uv.x >= ${f(A.smokeU0)}) {
    float doomH = clamp((${f(A.smokeVBase)} - uv.y) / ${f(A.smokeVBase - A.smokeVTip)}, 0.0, 1.0);
    float doomPhase = uDoomTime * ${f((2 * Math.PI) / DOOM_SMOKE_SWAY_PERIOD)} + uDoomShift * 6.2832;
    transformed.x += ${f(DOOM_SMOKE_SWAY)} * doomH * doomH * sin(doomPhase);
    transformed.z += ${f(DOOM_SMOKE_SWAY * 0.5)} * doomH * doomH * cos(doomPhase * 0.7);
}
`;

const FRAGMENT_MAP = /* glsl */`
float doomGlow = 0.0;
#ifdef USE_MAP
    vec4 sampledDiffuseColor;
    if (vMapUv.x >= ${f(A.smokeU0)}) {
        float sx = (vMapUv.x - ${f(A.smokeU0)}) / ${f(A.smokeU1 - A.smokeU0)};
        float sy = (${f(A.smokeVBase)} - vMapUv.y) / ${f(A.smokeVBase - A.smokeVTip)};
        sampledDiffuseColor = texture2D(uDoomSmoke, vec2(sx * uDoomMirror + uDoomShift, sy));
    } else if (vMapUv.y >= ${f(A.flameVTip)}) {
        float fx = vMapUv.x < ${f(A.flameTileA[1])}
            ? (vMapUv.x - ${f(A.flameTileA[0])}) / ${f(A.flameTileA[1] - A.flameTileA[0])}
            : (vMapUv.x - ${f(A.flameTileB[0])}) / ${f(A.flameTileB[1] - A.flameTileB[0])} + 0.5;
        float fy = (${f(A.flameVBase)} - vMapUv.y) / ${f(A.flameVBase - A.flameVTip)};
        sampledDiffuseColor = texture2D(uDoomFlame, vec2(fx * uDoomMirror + uDoomShift, fy));
        doomGlow = ${f(DOOM_FLAME_GLOW)};
    } else {
        sampledDiffuseColor = texture2D(map, vMapUv);
    }
    diffuseColor *= sampledDiffuseColor;
#endif
`;

// Flames: self-lit, and written premultiplied at the grade-exempt marker alpha so the screen
// grade passes them through. Everything else on the cards is cutout, written opaque (alpha 1).
const FRAGMENT_GLOW = /* glsl */`
outgoingLight = mix(outgoingLight, diffuseColor.rgb, doomGlow);
if (doomGlow > 0.0) {
    outgoingLight *= ${f(SCREEN_GRADE_EXEMPT_ALPHA)};
    diffuseColor.a = ${f(SCREEN_GRADE_EXEMPT_ALPHA)};
} else {
    diffuseColor.a = 1.0;
}
#include <opaque_fragment>
`;

/** Golden-ratio hash of an instance id → [0, 1). */
const instanceShift = (seed: number): number => (((seed * 0.6180339887) % 1) + 1) % 1;

/**
 * Patch a barrel fire material (in place) to draw its flame and smoke cards from the Doom
 * fire sims. `seed` (e.g. the placement instance id) picks this instance's shift / mirror.
 */
export function applyDoomFire(material: THREE.MeshStandardMaterial, seed: number): THREE.MeshStandardMaterial {
    const { flame, smoke } = getSims();
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uDoomTime = doomTime;
        shader.uniforms.uDoomFlame = { value: flame.tex };
        shader.uniforms.uDoomSmoke = { value: smoke.tex };
        shader.uniforms.uDoomShift = { value: instanceShift(seed) };
        shader.uniforms.uDoomMirror = { value: seed % 2 === 0 ? 1 : -1 };
        const decl = 'uniform float uDoomTime;\nuniform float uDoomShift;\nuniform float uDoomMirror;\n';
        shader.vertexShader = decl + shader.vertexShader.replace('#include <begin_vertex>', VERTEX_SWAY);
        shader.fragmentShader = decl + 'uniform sampler2D uDoomFlame;\nuniform sampler2D uDoomSmoke;\n'
            + shader.fragmentShader
                .replace('#include <map_fragment>', FRAGMENT_MAP)
                .replace('#include <opaque_fragment>', FRAGMENT_GLOW);
    };
    material.customProgramCacheKey = () => 'doom-fire';
    // Replace blending: the cards are alpha-tested cutouts, and the written alpha must reach the
    // composer target as-is (the grade-exempt marker), not blended with what is behind.
    material.blending = THREE.CustomBlending;
    material.blendEquation = THREE.AddEquation;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.ZeroFactor;
    material.blendSrcAlpha = THREE.OneFactor;
    material.blendDstAlpha = THREE.ZeroFactor;
    return material;
}
