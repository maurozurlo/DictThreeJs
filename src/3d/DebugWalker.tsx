import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useLoader, useThree } from '@react-three/fiber';
import { PerspectiveCamera } from '@react-three/drei';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import * as THREE from 'three';
import { useGameStore } from '../Stores/GameState';
import { useDebugEditStore } from '../Stores/DebugEditStore';
import { PLAZA_CENTRE } from '../assets/data/road-plans/common';
import { STREET_SIDEWALK_Y } from '../Constants/Traffic';
import {
    STREET_COLLIDER_GROUP, WALK_AVATAR_HEIGHT, WALK_AVATAR_IDLE_URL, WALK_AVATAR_MATERIAL_PART, WALK_AVATAR_MODEL_URL,
    WALK_AVATAR_TEXTURES, WALK_AVATAR_TINTS, WALK_CAMERA_DISTANCE, WALK_CAMERA_DISTANCE_MAX, WALK_CAMERA_DISTANCE_MIN,
    WALK_CAMERA_FOV, WALK_CAMERA_LOOK_SPEED, WALK_CAMERA_PITCH, WALK_CAMERA_PITCH_MAX, WALK_CAMERA_PITCH_MIN,
    WALK_CAMERA_TARGET_HEIGHT, WALK_CAMERA_WALL_PAD, WALK_CLIP_NATURAL_SPEED, WALK_COLLIDER_EXCLUDED_PREFIXES,
    WALK_COLLIDER_REFRESH_S, WALK_GRAVITY, WALK_GRID_CELL, WALK_HEIGHT, WALK_JUMP_SPEED, WALK_KILL_Y, WALK_RADIUS,
    WALK_RUN_SPEED, WALK_SNAP_DOWN, WALK_SPEED, WALK_STEP_HEIGHT, WALK_TURN_RATE,
} from '../Constants/DebugWalk';
import {
    buildCollisionWorld, groundAt, pushOut, capsuleCentres, raycast, stepWalker,
    type CollisionWorld, type WalkerParams, type WalkerState,
} from '../Utils/WalkCollision';

const PARAMS: WalkerParams = {
    radius: WALK_RADIUS, height: WALK_HEIGHT, stepHeight: WALK_STEP_HEIGHT, snapDown: WALK_SNAP_DOWN,
    gravity: WALK_GRAVITY, jumpSpeed: WALK_JUMP_SPEED,
};

/** Frame-time ceiling for the physics step (a tab-switch hitch must not fling the walker). */
const MAX_DT = 1 / 20;

// ---------------------------------------------------------------------------
// Collider snapshot
// ---------------------------------------------------------------------------

/** The placed model a mesh belongs to (PlacedObject tags its root with userData.modelName). */
function modelNameOf(o: THREE.Object3D | null): string | undefined {
    for (let n = o; n; n = n.parent) {
        const name = n.userData?.modelName as string | undefined;
        if (name !== undefined) return name;
    }
    return undefined;
}

/** Visible, solid meshes under the collider group — skips the debug gizmo and excluded models. */
function collectColliderMeshes(root: THREE.Object3D): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    const visit = (o: THREE.Object3D) => {
        if (!o.visible || o.type.includes('TransformControls')) return;
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh && !(mesh as THREE.SkinnedMesh).isSkinnedMesh) {
            const name = modelNameOf(mesh);
            if (!name || !WALK_COLLIDER_EXCLUDED_PREFIXES.some((p) => name.startsWith(p))) out.push(mesh);
        }
        for (const c of o.children) visit(c);
    };
    visit(root);
    return out;
}

/** Identity of a mesh set: which meshes, and where they stand (editor moves, tier swaps). */
function meshSignature(meshes: readonly THREE.Mesh[]): string {
    return meshes.map((m) => {
        const e = m.matrixWorld.elements;
        return `${m.id}@${e[12].toFixed(2)},${e[13].toFixed(2)},${e[14].toFixed(2)},${e[0].toFixed(3)},${e[2].toFixed(3)}`;
    }).join('|');
}

/** All mesh triangles in world space, 9 floats each. */
function worldTriangles(meshes: readonly THREE.Mesh[]): Float32Array {
    let count = 0;
    for (const m of meshes) {
        const g = m.geometry;
        count += Math.floor((g.index ? g.index.count : g.attributes.position.count) / 3);
    }
    const out = new Float32Array(count * 9);
    const v = new THREE.Vector3();
    let o = 0;
    for (const m of meshes) {
        const g = m.geometry;
        const pos = g.attributes.position;
        const idx = g.index;
        const n = idx ? idx.count : pos.count;
        for (let i = 0; i + 2 < n; i += 3) {
            for (let k = 0; k < 3; k++) {
                v.fromBufferAttribute(pos, idx ? idx.getX(i + k) : i + k).applyMatrix4(m.matrixWorld);
                out[o++] = v.x; out[o++] = v.y; out[o++] = v.z;
            }
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

interface Avatar {
    model: THREE.Group;
    mixer: THREE.AnimationMixer;
    walkClip: THREE.AnimationClip | null;
    idleClip: THREE.AnimationClip | null;
    scale: number;
    /** Lift so the feet sit at the group origin (already scaled). */
    yOffset: number;
}

const longestClip = (clips: THREE.AnimationClip[]): THREE.AnimationClip | null =>
    clips.reduce<THREE.AnimationClip | null>((best, c) => (best === null || c.duration > best.duration ? c : best), null);

function useAvatar(): Avatar {
    const [source, idleFbx] = useLoader(FBXLoader, [WALK_AVATAR_MODEL_URL, WALK_AVATAR_IDLE_URL]);
    const parts = Object.keys(WALK_AVATAR_TEXTURES) as Array<keyof typeof WALK_AVATAR_TEXTURES>;
    const textures = useLoader(THREE.TextureLoader, parts.map((p) => WALK_AVATAR_TEXTURES[p]));
    return useMemo(() => {
        const texOf = Object.fromEntries(parts.map((p, i) => {
            textures[i].colorSpace = THREE.SRGBColorSpace;
            return [p, textures[i]];
        })) as Record<keyof typeof WALK_AVATAR_TEXTURES, THREE.Texture>;
        const bounds = new THREE.Box3().setFromObject(source);
        const scale = WALK_AVATAR_HEIGHT / Math.max(bounds.max.y - bounds.min.y, 1e-3);
        const model = cloneSkeleton(source) as THREE.Group;
        model.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.castShadow = true;
            mesh.frustumCulled = false; // skinned bounds don't follow the bones
            const apply = (m: THREE.Material): THREE.Material => {
                const mat = m.clone() as THREE.MeshPhongMaterial;
                const part = WALK_AVATAR_MATERIAL_PART[m.name];
                if (!part) return mat;
                mat.map = texOf[part];
                mat.color = new THREE.Color(WALK_AVATAR_TINTS[part]);
                return mat;
            };
            mesh.material = Array.isArray(mesh.material) ? mesh.material.map(apply) : apply(mesh.material);
        });
        return {
            model,
            mixer: new THREE.AnimationMixer(model),
            walkClip: longestClip(source.animations),
            idleClip: longestClip(idleFbx.animations),
            scale,
            yOffset: -bounds.min.y * scale,
        };
    // parts is a constant key list
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [source, idleFbx, textures]);
}

// ---------------------------------------------------------------------------
// Spawn
// ---------------------------------------------------------------------------

/**
 * Where the street camera was looking (the walker appears where you were looking), else the
 * plaza centre. Feet on the ground below that point.
 */
function spawnPoint(world: CollisionWorld): [number, number, number] {
    const { cameraPos, cameraRotation } = useGameStore.getState().scene.camera;
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(cameraRotation[0], cameraRotation[1], 0, 'XYZ'));
    const t = raycast(world, cameraPos[0], cameraPos[1], cameraPos[2], dir.x, dir.y, dir.z, 2000);
    if (t !== null) {
        const x = cameraPos[0] + dir.x * t, y = cameraPos[1] + dir.y * t, z = cameraPos[2] + dir.z * t;
        const g = groundAt(world, x, z, y + 0.5);
        if (g !== null) return [x, g, z];
    }
    const [px, pz] = PLAZA_CENTRE;
    return [px, groundAt(world, px, pz, 1000) ?? STREET_SIDEWALK_Y, pz];
}

// ---------------------------------------------------------------------------
// DebugWalker
// ---------------------------------------------------------------------------

/**
 * Debug third-person walk around the street. Owns the default camera while mounted (an orbit
 * camera that pulls in when a wall is behind the walker) and moves a citizen avatar with WASD,
 * colliding against the visible street meshes (src/Utils/WalkCollision.ts). Mount inside the
 * StreetView group, beside the STREET_COLLIDER_GROUP it collides with.
 *
 * Keys: WASD / arrows move, Shift runs, Space jumps, R respawns. Right-click locks the pointer for
 * mouse-look (Esc releases); the wheel zooms.
 */
export default function DebugWalker() {
    const { scene, gl } = useThree();
    const avatar = useAvatar();
    const camRef = useRef<THREE.PerspectiveCamera>(null);
    const avatarRef = useRef<THREE.Group>(null);

    const world = useRef<CollisionWorld | null>(null);
    const signature = useRef('');
    const sinceRefresh = useRef(Infinity);
    const walker = useRef<WalkerState | null>(null);
    const keys = useRef(new Set<string>());
    const jumpQueued = useRef(false);
    const view = useRef({ yaw: useGameStore.getState().scene.camera.cameraRotation[1], pitch: WALK_CAMERA_PITCH, dist: WALK_CAMERA_DISTANCE, shownDist: WALK_CAMERA_DISTANCE });
    const facing = useRef(0);
    const anim = useRef<{ walk: THREE.AnimationAction | null; idle: THREE.AnimationAction | null; moving: boolean }>({ walk: null, idle: null, moving: false });

    // The placement gizmo would be a collider (and a confusing one) — drop any editor selection.
    useEffect(() => { useDebugEditStore.getState().selectForEdit(null); }, []);

    // Walk / idle actions, started in the same effect as their cleanup (StrictMode-safe).
    useEffect(() => {
        const walk = avatar.walkClip ? avatar.mixer.clipAction(avatar.walkClip) : null;
        const idle = avatar.idleClip ? avatar.mixer.clipAction(avatar.idleClip) : null;
        (idle ?? walk)?.play();
        anim.current = { walk, idle, moving: !idle };
        return () => { avatar.mixer.stopAllAction(); };
    }, [avatar]);

    useEffect(() => {
        const typing = (e: Event) => {
            const t = e.target as HTMLElement | null;
            return !!t && (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox' || t.tagName === 'TEXTAREA' || t.isContentEditable);
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (typing(e)) return;
            if (e.code === 'Space') {
                e.preventDefault(); // don't toggle the focused banner checkbox / scroll
                jumpQueued.current = true;
            }
            if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey && world.current) {
                const [x, y, z] = spawnPoint(world.current);
                walker.current = { x, y, z, vy: 0, grounded: true };
            }
            keys.current.add(e.code);
        };
        const onKeyUp = (e: KeyboardEvent) => { keys.current.delete(e.code); };
        const onBlur = () => keys.current.clear();
        const onMouseMove = (e: MouseEvent) => {
            if (document.pointerLockElement !== gl.domElement) return;
            const v = view.current;
            v.yaw -= e.movementX * WALK_CAMERA_LOOK_SPEED;
            v.pitch = Math.min(WALK_CAMERA_PITCH_MAX, Math.max(WALK_CAMERA_PITCH_MIN, v.pitch + e.movementY * WALK_CAMERA_LOOK_SPEED));
        };
        const onMouseDown = (e: MouseEvent) => { if (e.button === 2) gl.domElement.requestPointerLock(); };
        const onContextMenu = (e: MouseEvent) => e.preventDefault();
        const onWheel = (e: WheelEvent) => {
            const v = view.current;
            v.dist = Math.min(WALK_CAMERA_DISTANCE_MAX, Math.max(WALK_CAMERA_DISTANCE_MIN, v.dist * (1 + e.deltaY * 0.001)));
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('keyup', onKeyUp);
        document.addEventListener('mousemove', onMouseMove);
        window.addEventListener('blur', onBlur);
        gl.domElement.addEventListener('mousedown', onMouseDown);
        gl.domElement.addEventListener('contextmenu', onContextMenu);
        gl.domElement.addEventListener('wheel', onWheel, { passive: true });
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('keyup', onKeyUp);
            document.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('blur', onBlur);
            gl.domElement.removeEventListener('mousedown', onMouseDown);
            gl.domElement.removeEventListener('contextmenu', onContextMenu);
            gl.domElement.removeEventListener('wheel', onWheel);
            if (document.pointerLockElement === gl.domElement) document.exitPointerLock();
        };
    }, [gl]);

    useFrame((_, rawDelta) => {
        const dt = Math.min(rawDelta, MAX_DT);

        // Re-snapshot the colliders when the street's meshes change (load, tier swap, editor move).
        sinceRefresh.current += rawDelta;
        if (sinceRefresh.current >= WALK_COLLIDER_REFRESH_S) {
            sinceRefresh.current = 0;
            const root = scene.getObjectByName(STREET_COLLIDER_GROUP);
            if (root) {
                const meshes = collectColliderMeshes(root);
                const sig = meshSignature(meshes);
                if (sig !== signature.current && meshes.length > 0) {
                    signature.current = sig;
                    const tris = worldTriangles(meshes);
                    world.current = buildCollisionWorld(tris, WALK_GRID_CELL);
                    console.log(`[walk] colliders: ${meshes.length} meshes, ${tris.length / 9} triangles`);
                }
            }
        }
        const w = world.current;
        if (!w) return;
        if (!walker.current) {
            const [x, y, z] = spawnPoint(w);
            walker.current = { x, y, z, vy: 0, grounded: true };
            // standing inside something at spawn: shove clear before the first step
            const r = pushOut(w, x, z, capsuleCentres(y, PARAMS), WALK_RADIUS);
            walker.current.x = r.x;
            walker.current.z = r.z;
        }
        const s = walker.current;
        const v = view.current;

        // Input, relative to the camera's heading.
        const k = keys.current;
        const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
        const side = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
        const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw);
        const dirX = -sy * fwd + cy * side;
        const dirZ = -cy * fwd - sy * side;
        const running = k.has('ShiftLeft') || k.has('ShiftRight');
        const speed = running ? WALK_RUN_SPEED : WALK_SPEED;
        const moving = dirX !== 0 || dirZ !== 0;

        stepWalker(w, s, { dirX, dirZ, speed, jump: jumpQueued.current }, dt, PARAMS);
        jumpQueued.current = false;
        if (s.y < WALK_KILL_Y) walker.current = null; // fell off the world: respawn next frame

        // Avatar: position, turn toward travel, walk / idle.
        const g = avatarRef.current;
        if (g) {
            if (moving) {
                const want = Math.atan2(dirX, dirZ); // Mixamo rigs face +Z
                let diff = want - facing.current;
                diff = Math.atan2(Math.sin(diff), Math.cos(diff));
                facing.current += Math.sign(diff) * Math.min(Math.abs(diff), WALK_TURN_RATE * dt);
            }
            g.position.set(s.x, s.y + avatar.yOffset, s.z);
            g.rotation.y = facing.current;
        }
        const a = anim.current;
        if (moving !== a.moving && a.walk && a.idle) {
            const to = moving ? a.walk : a.idle;
            to.reset();
            to.crossFadeFrom(moving ? a.idle : a.walk, 0.2, false);
            to.play();
            a.moving = moving;
        }
        if (a.walk) a.walk.timeScale = moving ? Math.min(2.5, speed / WALK_CLIP_NATURAL_SPEED) : 1;
        avatar.mixer.update(dt);

        // Orbit camera, pulled in front of anything between it and the walker.
        const cam = camRef.current;
        if (cam) {
            const cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
            const lookX = -sy * cp, lookY = -sp, lookZ = -cy * cp; // camera's view direction
            const tx = s.x, ty = s.y + WALK_CAMERA_TARGET_HEIGHT, tz = s.z;
            const hit = raycast(w, tx, ty, tz, -lookX, -lookY, -lookZ, v.dist);
            const allowed = hit === null ? v.dist : Math.max(0.5, hit - WALK_CAMERA_WALL_PAD);
            v.shownDist = allowed < v.shownDist ? allowed : v.shownDist + (allowed - v.shownDist) * Math.min(1, dt * 5);
            cam.position.set(tx - lookX * v.shownDist, ty - lookY * v.shownDist, tz - lookZ * v.shownDist);
            cam.lookAt(tx, ty, tz);
        }
    });

    return (
        <>
            <PerspectiveCamera makeDefault ref={camRef} fov={WALK_CAMERA_FOV} near={0.1} far={1000} />
            <group ref={avatarRef}>
                <group scale={avatar.scale}>
                    <primitive object={avatar.model} />
                </group>
            </group>
        </>
    );
}
