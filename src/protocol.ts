// Binary wire format shared by host and controller (little-endian).
// Everything goes over ONE unordered, no-retransmit DataChannel (UDP-like).

export const MSG_INPUT = 0;
export const MSG_PING = 1;
export const MSG_PONG = 2;

export const FLAG_IOS = 1 << 0;
// Set once the phone's motion sensors run ("Tap to start"). Before that only slider moves send,
// so the host measures packet intervals only between packets that both carry this flag.
export const FLAG_MOTION = 1 << 1;

export type Vec3 = [number, number, number];

export interface InputState {
	seq: number;      // increments every packet, used to drop late packets and count losses
	flags: number;    // FLAG_IOS | FLAG_MOTION
	sliderL: number;  // 0..1
	sliderR: number;  // 0..1
	accel: Vec3;      // m/s², gravity removed       (DeviceMotionEvent.acceleration)
	accelG: Vec3;     // m/s², gravity included     (DeviceMotionEvent.accelerationIncludingGravity)
	gyro: Vec3;       // deg/s around z, x, y       (DeviceMotionEvent.rotationRate alpha, beta, gamma)
	interval: number; // ms between sensor samples
}

// Input layout: [0] type u8 | [1] flags u8 | [2..3] unused | [4..7] seq u32 | [8..55] 12 × f32
const FLOATS = 12;
export const INPUT_BYTES = 8 + FLOATS * 4;
// Ping layout:  [0] type u8 | [8..15] sender time f64 (echoed back unchanged as a pong)
export const PING_BYTES = 16;

export function emptyInput(): InputState {
	return {
		seq: 0,
		flags: 0,
		sliderL: 0,
		sliderR: 0,
		accel: [NaN, NaN, NaN],
		accelG: [NaN, NaN, NaN],
		gyro: [NaN, NaN, NaN],
		interval: NaN
	};
}

export function msgType(buf: ArrayBuffer): number {
	return new DataView(buf).getUint8(0);
}

export function encodeInput(s: InputState): ArrayBuffer {
	const buf = new ArrayBuffer(INPUT_BYTES);
	const v = new DataView(buf);
	v.setUint8(0, MSG_INPUT);
	v.setUint8(1, s.flags);
	v.setUint32(4, s.seq, true);
	const f = [s.sliderL, s.sliderR, ...s.accel, ...s.accelG, ...s.gyro, s.interval];
	for (let i = 0; i < FLOATS; i++) v.setFloat32(8 + i * 4, f[i], true);
	return buf;
}

export function decodeInput(buf: ArrayBuffer): InputState {
	const v = new DataView(buf);
	const f = (i: number) => v.getFloat32(8 + i * 4, true);
	return {
		seq: v.getUint32(4, true),
		flags: v.getUint8(1),
		sliderL: f(0),
		sliderR: f(1),
		accel: [f(2), f(3), f(4)],
		accelG: [f(5), f(6), f(7)],
		gyro: [f(8), f(9), f(10)],
		interval: f(11)
	};
}

export function encodePing(time: number): ArrayBuffer {
	const buf = new ArrayBuffer(PING_BYTES);
	const v = new DataView(buf);
	v.setUint8(0, MSG_PING);
	v.setFloat64(8, time, true);
	return buf;
}

export function readPingTime(buf: ArrayBuffer): number {
	return new DataView(buf).getFloat64(8, true);
}
