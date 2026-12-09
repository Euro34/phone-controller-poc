import QRCode from "qrcode";
import "./shared.css";
import "./controller.css";
import { createPeer, describeRoute } from "./rtc";
import { encodeAnswer, offerFromFragment, offerSdp, readSdp, type Offer } from "./pairing";
import { emptyInput, encodeInput, msgType, FLAG_IOS, FLAG_MOTION, MSG_PING, MSG_PONG, type InputState } from "./protocol";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const statusText = $("status");
const readout = $("readout");
const overlay = $("start");
const pairPanel = $("pair");
const answerBox = $<HTMLTextAreaElement>("answer");
const copyBtn = $<HTMLButtonElement>("copy");
const qrBtn = $<HTMLButtonElement>("show-qr");
const qrCanvas = $<HTMLCanvasElement>("answer-qr");
const pairMsg = $("pair-msg");
const startBtn = $("start-btn");
const waitingText = $("waiting");
const warnText = $("warn");

// iPadOS reports a desktop user agent, so also check for touch support
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent)
	|| (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const state: InputState = { ...emptyInput(), flags: isIOS ? FLAG_IOS : 0 };
let channel: RTCDataChannel | null = null;
let started = false; // "Tap to start" done: sensors running
let code = "";

if (!window.isSecureContext) {
	warnText.textContent = "Not HTTPS: motion sensors will be blocked. Open the https:// URL from the QR code.";
}

// ---------- connection ----------
// The QR code's fragment holds the host's offer (src/pairing.ts). The phone answers it, and the
// user carries the answer back to the host as a code.
const offer = offerFromFragment(location.hash.slice(1));
if (offer) {
	connect(offer).catch(err => {
		console.error(err);
		pairMsg.textContent = `Couldn't make a code: ${err}`;
	});
} else {
	answerBox.placeholder = "";
	pairMsg.textContent = "This link has no pairing data. Scan the QR code on the computer again.";
}

async function connect(offer: Offer) {
	const p = createPeer();
	p.onconnectionstatechange = () => {
		statusText.textContent = `webrtc ${p.connectionState}`;
		// Show which of the computer's addresses answered: Wi-Fi or USB
		if (p.connectionState === "connected") {
			void describeRoute(p).then(r => {
				if (p.connectionState === "connected") statusText.textContent = `webrtc connected · ${r}`;
			});
		}
		if (p.connectionState === "failed") {
			pairMsg.textContent = "Couldn't connect. Check that both devices are on the same Wi-Fi (or the phone "
				+ "is tethered by USB) and that the computer has the right IP, then scan its new QR code.";
		}
		render();
	};
	p.ondatachannel = e => setupChannel(e.channel);
	await p.setRemoteDescription({ type: "offer", sdp: offerSdp(offer) });
	const answer = await p.createAnswer();
	// This starts the connectivity checks to the host right away, before the user has entered the
	// code there. That's fine: the host's browser already answers them, and once it gets the code
	// the connection opens at the next check (tested in Chrome with the code entered 4 minutes later).
	await p.setLocalDescription(answer);
	const info = readSdp(answer.sdp ?? "");
	if (!info) throw new Error("this browser's answer has no sha-256 fingerprint");
	code = encodeAnswer(info);
	answerBox.value = code;
	copyBtn.disabled = qrBtn.disabled = false;
}

function setupChannel(ch: RTCDataChannel) {
	ch.binaryType = "arraybuffer";
	// Set before onOpen can run below: render() and send() read it. When it was set last, a channel
	// that arrived already open rendered as closed, and if "Tap to start" had been pressed before
	// connecting, nothing rendered again, so the overlay stayed on "Waiting for the computer…".
	channel = ch;
	let opened = false;
	const onOpen = () => {
		if (opened) return;
		opened = true;
		state.seq = 0;
		pairMsg.textContent = "";
		render();
		send();
	};
	// A channel the other side created can already be open when it reaches us,
	// and then some browsers never fire "open" for it.
	if (ch.readyState === "open") onOpen();
	else ch.onopen = onOpen;
	ch.onclose = () => {
		statusText.textContent = "disconnected: scan the computer's new QR code";
		render();
	};
	ch.onmessage = e => {
		const buf = e.data as ArrayBuffer;
		if (msgType(buf) === MSG_PING) {
			new DataView(buf).setUint8(0, MSG_PONG); // echo the host's timestamp back
			ch.send(buf);
		}
	};
}

function send() {
	if (channel?.readyState !== "open") return;
	// If the network backs up, drop this sample instead of queueing old input
	if (channel.bufferedAmount > 4096) return;
	state.seq++;
	channel.send(encodeInput(state));
	sendTimes.push(performance.now());
}

// The overlay stays up until the sensors are started and the computer is connected.
// The code stays on it until then, in case the user taps Start before entering it.
function render() {
	const open = channel?.readyState === "open";
	pairPanel.hidden = open;
	startBtn.hidden = started;
	waitingText.hidden = !started || open;
	overlay.hidden = started && open;
}

// ---------- code: copy, or show it as a QR code for the computer's camera ----------
copyBtn.addEventListener("click", async () => {
	try {
		await navigator.clipboard.writeText(code);
	} catch {
		// Older browsers, or clipboard access refused: copy the selection instead
		answerBox.select();
		document.execCommand("copy");
	}
	copyBtn.textContent = "Copied";
	setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
});

qrBtn.addEventListener("click", async () => {
	if (qrCanvas.hidden) await QRCode.toCanvas(qrCanvas, code, { width: 220, margin: 2 });
	qrCanvas.hidden = !qrCanvas.hidden;
	qrBtn.textContent = qrCanvas.hidden ? "Show QR code" : "Hide QR code";
});

// ---------- sensors ----------
$("start-btn").addEventListener("click", async () => {
	// iOS: requestPermission() must be called directly inside a tap handler,
	// so it is the very first thing here (before any other await).
	const DME = window.DeviceMotionEvent as unknown as {
		requestPermission?: () => Promise<"granted" | "denied">;
	} | undefined;
	if (!DME) {
		warnText.textContent = "This browser has no DeviceMotionEvent.";
		return;
	}
	if (typeof DME.requestPermission === "function") {
		try {
			if ((await DME.requestPermission()) !== "granted") {
				warnText.textContent = "Motion permission denied. On iOS: close the tab and reopen it to be asked again.";
				return;
			}
		} catch (err) {
			warnText.textContent = `Permission request failed: ${err}`;
			return;
		}
	}
	startSensors();
	window.addEventListener("devicemotion", onMotion);
	state.flags |= FLAG_MOTION;
	started = true;
	render();
	try {
		await navigator.wakeLock?.request("screen"); // keep the screen (and sensors) on
	} catch { /* not supported: fine for a PoC */ }
});

// Two sources, and every new reading is sent at once: the sensors are the send clock.
// - Generic Sensor API (Chrome on Android): each sensor is asked for the highest frequency, which
//   the browser clamps to the most it allows. Accelerometer and gyroscope report separately, so
//   each of their readings goes out as soon as it arrives instead of waiting for the other.
// - devicemotion (everywhere, ~60 Hz): the fallback, and the only source on iOS. While a Generic
//   Sensor is delivering, devicemotion only fills the fields it doesn't cover and doesn't send.
interface GenericSensor extends EventTarget {
	readonly x: number | null;
	readonly y: number | null;
	readonly z: number | null;
	readonly timestamp: number | null;
	start(): void;
}
type SensorCtor = new (options: { frequency: number; referenceFrame?: "device" | "screen" }) => GenericSensor;

const REQUESTED_HZ = 1000;      // more than any browser allows: clamped to the maximum (Chrome: 60 Hz, it logs a warning)
const FRESH_MS = 250;           // a source counts as live if it delivered this recently
const RAD_TO_DEG = 180 / Math.PI;
const lastReading = { accelG: -Infinity, accel: -Infinity, gyro: -Infinity }; // Generic Sensor, performance.now()
let sensorSource = "—";
let lastAccelTs = NaN;
let sendTimes: number[] = [];    // send times over the last second, for the local rate readout

const fresh = (t: number) => performance.now() - t < FRESH_MS;

function startSensors() {
	const ctors = window as unknown as Record<string, SensorCtor | undefined>;
	const start = (name: string, onReading: (s: GenericSensor) => void) => {
		const Ctor = ctors[name];
		if (!Ctor) return;
		try {
			const s = new Ctor({ frequency: REQUESTED_HZ, referenceFrame: "device" });
			s.addEventListener("reading", () => {
				onReading(s);
				send();
			});
			// Not allowed or no such hardware: devicemotion covers it
			s.addEventListener("error", e => console.warn(name, (e as Event & { error?: unknown }).error));
			s.start();
		} catch (err) {
			console.warn(name, err);
		}
	};
	// Same axes and units as devicemotion: device frame, m/s²; the gyroscope reports rad/s
	// around x, y, z, where devicemotion has deg/s as alpha (z), beta (x), gamma (y).
	start("Accelerometer", s => {
		state.accelG = [s.x ?? NaN, s.y ?? NaN, s.z ?? NaN];
		const ts = s.timestamp ?? NaN;
		state.interval = ts - lastAccelTs;
		lastAccelTs = ts;
		lastReading.accelG = performance.now();
	});
	start("LinearAccelerationSensor", s => {
		state.accel = [s.x ?? NaN, s.y ?? NaN, s.z ?? NaN];
		lastReading.accel = performance.now();
	});
	start("Gyroscope", s => {
		state.gyro = [(s.z ?? NaN) * RAD_TO_DEG, (s.x ?? NaN) * RAD_TO_DEG, (s.y ?? NaN) * RAD_TO_DEG];
		lastReading.gyro = performance.now();
	});
}

function onMotion(e: DeviceMotionEvent) {
	const a = e.acceleration, g = e.accelerationIncludingGravity, r = e.rotationRate;
	if (!fresh(lastReading.accel)) state.accel = [a?.x ?? NaN, a?.y ?? NaN, a?.z ?? NaN];
	if (!fresh(lastReading.gyro)) state.gyro = [r?.alpha ?? NaN, r?.beta ?? NaN, r?.gamma ?? NaN];
	if (fresh(lastReading.accelG)) return; // the Generic Sensors are sending
	state.accelG = [g?.x ?? NaN, g?.y ?? NaN, g?.z ?? NaN];
	state.interval = e.interval;
	send();
}

// ---------- sliders (multi-touch: each track captures its own finger) ----------
function makeSlider(side: "left" | "right", onChange: (v: number) => void) {
	const track = $(`track-${side}`);
	const fill = $(`fill-${side}`);
	const label = $(`val-${side}`);
	const update = (e: PointerEvent) => {
		const r = track.getBoundingClientRect();
		const v = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
		fill.style.height = `${v * 100}%`;
		label.textContent = `${Math.round(v * 100)}%`;
		onChange(v);
		send();
	};
	track.addEventListener("pointerdown", e => {
		track.setPointerCapture(e.pointerId);
		update(e);
	});
	// pointermove is batched to the display's frame rate; pointerrawupdate (Chrome) fires for
	// every touch report, often 120 Hz or more, so slider moves go out as soon as they happen.
	const moveEvent = ("onpointerrawupdate" in window ? "pointerrawupdate" : "pointermove") as "pointermove";
	track.addEventListener(moveEvent, e => {
		if (track.hasPointerCapture(e.pointerId)) update(e);
	});
}
makeSlider("left", v => (state.sliderL = v));
makeSlider("right", v => (state.sliderR = v));

// Small local readout so you can compare phone vs host. 10 Hz, not every frame: the sensor
// events and sends share this thread, and redrawing text at 60 Hz would only delay them.
const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(2).padStart(6) : "     —");
setInterval(() => {
	const now = performance.now();
	sendTimes = sendTimes.filter(t => now - t < 1000);
	if (started) sensorSource = fresh(lastReading.accelG) ? "Generic Sensor API" : "devicemotion";
	readout.textContent =
		`seq ${state.seq}  ·  ${sendTimes.length} packets/s\n` +
		`sensors ${sensorSource}, ${fmt(state.interval).trim()} ms\n` +
		`a+g ${state.accelG.map(fmt).join(" ")}\n` +
		`gyro ${state.gyro.map(fmt).join(" ")}`;
}, 100);
