import type { Vec3 } from "./protocol";

type Mat3 = number[][];

// Direction of "up" in the phone's own axes (x = right, y = toward the top edge, z = out of the screen).
// Per the W3C spec, accelerationIncludingGravity at rest points UP (lying face-up gives ≈ (0, 0, +9.81)).
// iOS has historically reported the opposite sign, hence `invert`.
export function gravityUp(a: Vec3, invert: boolean): Vec3 | null {
	const n = Math.hypot(a[0], a[1], a[2]);
	if (!Number.isFinite(n) || n < 1e-3) return null;
	const s = (invert ? -1 : 1) / n;
	return [a[0] * s, a[1] * s, a[2] * s];
}

export function lerpNormalize(a: Vec3, b: Vec3, t: number): Vec3 {
	const v: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
	const n = Math.hypot(v[0], v[1], v[2]) || 1;
	return [v[0] / n, v[1] / n, v[2] / n];
}

// Smallest rotation R taking u onto screen-up (0, 1, 0) (Rodrigues' formula):
//   v = u × b,  c = u · b,  R = I + [v]× + [v]×² / (1 + c)
// Gravity tells us pitch and roll but not yaw, so this picks the rotation with no extra yaw.
export function rotationToUp(u: Vec3): Mat3 {
	const [ux, uy, uz] = u;
	const c = uy;
	if (1 + c < 1e-6) return [[-1, 0, 0], [0, -1, 0], [0, 0, 1]]; // upside down: rotate 180° in-plane
	const vx = -uz, vy = 0, vz = ux; // u × (0, 1, 0)
	const K = [[0, -vz, vy], [vz, 0, -vx], [-vy, vx, 0]];
	const K2 = K.map((row, i) => row.map((_, j) => K[i][0] * K[0][j] + K[i][1] * K[1][j] + K[i][2] * K[2][j]));
	const k = 1 / (1 + c);
	return K.map((row, i) => row.map((_, j) => (i === j ? 1 : 0) + K[i][j] + K2[i][j] * k));
}

// Phone/world axes have y pointing UP; CSS has y pointing DOWN. Convert with S·R·S, S = diag(1, -1, 1).
export function toCssMatrix3d(R: Mat3): string {
	const s = [1, -1, 1];
	const m = (i: number, j: number) => (s[i] * R[i][j] * s[j]).toFixed(5);
	// matrix3d() is column-major
	return `matrix3d(${m(0, 0)},${m(1, 0)},${m(2, 0)},0,${m(0, 1)},${m(1, 1)},${m(2, 1)},0,${m(0, 2)},${m(1, 2)},${m(2, 2)},0,0,0,0,1)`;
}

// θ: rotation within the screen plane (this is the "steering wheel" angle; ±90° when held in landscape)
// φ: how far the screen leans back toward the sky
export function tiltAngles(u: Vec3): { inPlane: number; lean: number } {
	const deg = 180 / Math.PI;
	return {
		inPlane: Math.atan2(u[0], u[1]) * deg,
		lean: Math.asin(Math.max(-1, Math.min(1, u[2]))) * deg
	};
}
