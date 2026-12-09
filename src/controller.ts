import QRCode from "qrcode";
import "./shared.css";
import "./controller.css";
import { createPeer } from "./rtc";
import { encodeAnswer, offerFromFragment, offerSdp, readSdp, type Offer } from "./pairing";
import { emptyInput, encodeInput, msgType, FLAG_IOS, MSG_PING, MSG_PONG, type InputState } from "./protocol";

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

// iPadOS pretends to be a Mac, so also check for touch support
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
// The QR code's fragment holds the Mac's offer (src/pairing.ts). The phone answers it, and the
// user carries the answer back to the Mac as a code.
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
		if (p.connectionState === "failed") {
			pairMsg.textContent = "Couldn't connect. Check that both devices are on the same Wi-Fi and that the "
				+ "computer has the right IP, then scan its new QR code.";
		}
		render();
	};
	p.ondatachannel = e => setupChannel(e.channel);
	await p.setRemoteDescription({ type: "offer", sdp: offerSdp(offer) });
	const answer = await p.createAnswer();
	// This starts the connectivity checks to the Mac right away, before the user has entered the
	// code there. That's fine: the Mac's browser already answers them, and once it gets the code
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
	channel = ch;
}

function send() {
	if (channel?.readyState !== "open") return;
	// If the network backs up, drop this sample instead of queueing old input
	if (channel.bufferedAmount > 4096) return;
	state.seq++;
	channel.send(encodeInput(state));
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
	window.addEventListener("devicemotion", onMotion);
	started = true;
	render();
	try {
		await navigator.wakeLock?.request("screen"); // keep the screen (and sensors) on
	} catch { /* not supported: fine for a PoC */ }
});

function onMotion(e: DeviceMotionEvent) {
	const a = e.acceleration, g = e.accelerationIncludingGravity, r = e.rotationRate;
	state.accel = [a?.x ?? NaN, a?.y ?? NaN, a?.z ?? NaN];
	state.accelG = [g?.x ?? NaN, g?.y ?? NaN, g?.z ?? NaN];
	state.gyro = [r?.alpha ?? NaN, r?.beta ?? NaN, r?.gamma ?? NaN];
	state.interval = e.interval;
	send(); // the sensor event is the send clock (~60 Hz on most phones)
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
	track.addEventListener("pointermove", e => {
		if (track.hasPointerCapture(e.pointerId)) update(e);
	});
}
makeSlider("left", v => (state.sliderL = v));
makeSlider("right", v => (state.sliderR = v));

// Small local readout so you can compare phone vs Mac
const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(2).padStart(6) : "     —");
function frame() {
	requestAnimationFrame(frame);
	readout.textContent =
		`seq ${state.seq}\n` +
		`a+g ${state.accelG.map(fmt).join(" ")}\n` +
		`gyro ${state.gyro.map(fmt).join(" ")}`;
}
requestAnimationFrame(frame);
