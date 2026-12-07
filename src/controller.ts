import "./shared.css";
import "./controller.css";
import { connectSignaling, type SignalMsg } from "./signaling";
import { createPeer, type Peer } from "./rtc";
import { emptyInput, encodeInput, msgType, FLAG_IOS, MSG_PING, MSG_PONG, type InputState } from "./protocol";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const sigText = $("sig");
const rtcText = $("rtc");
const readout = $("readout");
const startOverlay = $("start");
const warnText = $("warn");

// iPadOS pretends to be a Mac, so also check for touch support
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent)
	|| (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const state: InputState = { ...emptyInput(), flags: isIOS ? FLAG_IOS : 0 };
let peer: Peer | null = null;
let channel: RTCDataChannel | null = null;

if (!window.isSecureContext) {
	warnText.textContent = "Not HTTPS: motion sensors will be blocked. Open the https:// URL from the QR code.";
}

// ---------- connection ----------
const signaling = connectSignaling("controller", onSignal, s => (sigText.textContent = `signaling ${s}`));

async function onSignal(msg: SignalMsg) {
	switch (msg.type) {
		case "offer": {
			peer?.close();
			const p = createPeer(m => signaling.send(m));
			peer = p;
			p.pc.onconnectionstatechange = () => (rtcText.textContent = `webrtc ${p.pc.connectionState}`);
			p.pc.ondatachannel = e => setupChannel(e.channel);
			await p.setRemote({ type: "offer", sdp: msg.sdp });
			const answer = await p.pc.createAnswer();
			await p.pc.setLocalDescription(answer);
			signaling.send({ type: "answer", sdp: answer.sdp! });
			break;
		}
		case "ice":
			await peer?.addCandidate(msg.candidate);
			break;
	}
}

function setupChannel(ch: RTCDataChannel) {
	ch.binaryType = "arraybuffer";
	ch.onopen = () => {
		state.seq = 0;
		send();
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
	startOverlay.hidden = true;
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
