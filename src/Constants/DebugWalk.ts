/**
 * Debug third-person walk (debug mode, Street tab): steer a citizen avatar around the street
 * with collision against the visible street geometry. World units — the street is drawn ~3.7×
 * metric (see PED_WORLD_SCALE in CitizenModels), so metric values below carry that factor.
 */

/** World units per metre for people on the street (matches the citizens' PED_WORLD_SCALE). */
const UNITS_PER_METRE = 3.7;

/** Name of the StreetView group whose meshes the walker collides with (floor + placed objects). */
export const STREET_COLLIDER_GROUP = 'street-colliders';

/** Placed models the walker passes through: the skyline backdrop, flat decals, cloth flags. */
export const WALK_COLLIDER_EXCLUDED_PREFIXES: readonly string[] = [
    'env_skyline', 'env_graffiti_decal', 'env_burned_decal', 'env_pothole_decal', 'env_flag_small',
];

/** Collision capsule radius (u) — the sim's PED_RADIUS. */
export const WALK_RADIUS = 1.1;
/** Collision capsule height (u) — the fit citizen, 1.8 m. */
export const WALK_HEIGHT = 1.8 * UNITS_PER_METRE;
/** Anything up to this high is walked onto rather than blocking (kerbs 0.25, low steps). */
export const WALK_STEP_HEIGHT = 1.2;
/** A grounded walker sticks to ground up to this far below its feet (walking down a kerb). */
export const WALK_SNAP_DOWN = 0.6;

/** Walking ground speed (u/s) — the walk clip's natural pace. */
export const WALK_SPEED = 1.4 * UNITS_PER_METRE;
/** Shift-held run speed (u/s). */
export const WALK_RUN_SPEED = 4 * UNITS_PER_METRE;
/** Gravity (u/s²). */
export const WALK_GRAVITY = 9.81 * UNITS_PER_METRE;
/** Jump take-off speed (u/s) — about a half-metre hop. */
export const WALK_JUMP_SPEED = Math.sqrt(2 * WALK_GRAVITY * 0.5 * UNITS_PER_METRE);
/** Falling below this height (u) respawns the walker. */
export const WALK_KILL_Y = -60;
/** Avatar turn rate toward its travel direction (rad/s). */
export const WALK_TURN_RATE = 12;

/** Collision grid cell size (u). */
export const WALK_GRID_CELL = 4;
/** How often (s) the collider snapshot checks whether the street's meshes changed. */
export const WALK_COLLIDER_REFRESH_S = 1;

/** Orbit camera: look-at height above the feet (u). */
export const WALK_CAMERA_TARGET_HEIGHT = 5.2;
/** Orbit camera distance (u): default and the mouse-wheel range. */
export const WALK_CAMERA_DISTANCE = 16;
export const WALK_CAMERA_DISTANCE_MIN = 4;
export const WALK_CAMERA_DISTANCE_MAX = 60;
/** Gap kept between the camera and a wall behind the walker (u). */
export const WALK_CAMERA_WALL_PAD = 0.5;
/** Orbit pitch limits (rad, positive = looking down) and the starting pitch. */
export const WALK_CAMERA_PITCH_MIN = -0.5;
export const WALK_CAMERA_PITCH_MAX = 1.3;
export const WALK_CAMERA_PITCH = 0.3;
/** Mouse-look sensitivity (rad per pixel) while the pointer is locked. */
export const WALK_CAMERA_LOOK_SPEED = 0.0025;
/** Vertical field of view (degrees). */
export const WALK_CAMERA_FOV = 55;

/** Avatar: the fit citizen with a bright shirt so it stands out from the crowd. */
export const WALK_AVATAR_MODEL_URL = '/models/citizens/fitman_walking.fbx';
export const WALK_AVATAR_IDLE_URL = '/models/citizens/idle.fbx';
export const WALK_AVATAR_TEXTURES = {
    body: '/textures/peds/body_citizen.png',
    pants: '/textures/peds/pants_citizen.png',
    head: '/textures/peds/head_citizen1.png',
} as const;
export const WALK_AVATAR_TINTS = { body: '#f2c419', pants: '#3a4a6a', head: '#dda577' } as const;
/** Citizen FBX material names -> body part (same exports as CitizenModels' MATERIAL_PART). */
export const WALK_AVATAR_MATERIAL_PART: Readonly<Record<string, keyof typeof WALK_AVATAR_TEXTURES>> = {
    'Material #495': 'body',
    'Material #470': 'pants',
    'Material #482': 'head',
};
/** Avatar rendered height (u). */
export const WALK_AVATAR_HEIGHT = WALK_HEIGHT;
/** Ground speed (u/s) at which the walk clip plays at 1×. */
export const WALK_CLIP_NATURAL_SPEED = 1.4 * UNITS_PER_METRE;
