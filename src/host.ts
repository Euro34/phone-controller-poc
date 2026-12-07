import QRCode from "qrcode";
import "./shared.css";
import "./host.css";
import { connectSignaling, type SignalMsg } from "./signaling";
import { createPeer, describeRoute, type Peer } from "./rtc";
import {
	decodeInput, emptyInput, encodePing, msgType, readPingTime,
	FLAG_IOS, INPUT_BYTES, MSG_INPUT, MSG_PONG, type InputState, type Vec3
} from "./protocol";
import { Latency, LatencyGraph } from "./latency";
import { gravityUp, lerpNormalize, tiltAngles } from "./tilt";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const pairPanel = $("pair");
const phone = $("phone");
const fillL = $("fill-left"), fillR = $("fill-right");
const valL = $("val-left"), valR = $("val-right");
const tiltText = $("tilt");
const invertBox = $<HTMLInputElement>("invert");
const statsBody = $("stats-body");
const latency = new Latency();
const graph = new LatencyGraph($<HTMLCanvasElement>("latency-graph"), latency);
$("latency-reset").addEventListener("click", () => latency.reset());

$("url").textContent = __CONTROLLER_URL__;
QRCode.toCanvas($<HTMLCanvasElement>("qr"), __CONTROLLER_URL__, { width: 170, margin: 1 });

// ---------- connection ----------
let peer: Peer | null = null;
let channel: RTCDataChannel | null = null;
let sigStatus = "connecting";
let rtcStatus = "waiting for phone";
let route = "—";

// ---------- latest input + link stats ----------
let latest: InputState = emptyInput();
let hasInput = false;
let lastSeq = -1;
let lostOrLate = 0, late = 0, receivedThisSecond = 0, packetsPerSec = 0;
let rttLast = NaN;
let invertTouched = false;
invertBox.addEventListener("change", () => (invertTouched = true));

const signaling = connectSignaling("host", onSignal, s => (sigStatus = s));

async function onSignal(msg: SignalMsg) {
	switch (msg.type) {
		case "peer-joined": await startCall(); break;
		case "answer": await peer?.setRemote({ type: "answer", sdp: msg.sdp }); break;
		case "ice": await peer?.addCandidate(msg.candidate); break;
	}
}

async function startCall() {
	peer?.close();
	resetStats();
	const p = createPeer(m => signaling.send(m));
	peer = p;
	p.pc.onconnectionstatechange = () => (rtcStatus = p.pc.connectionState);

	// ordered:false + maxRetransmits:0 → behaves like UDP. A lost packet is skipped,
	// and newer input is never stuck waiting behind a retransmission.
	const ch = p.pc.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
	ch.binaryType = "arraybuffer";
	ch.onmessage = e => onData(e.data as ArrayBuffer);
	channel = ch;

	const offer = await p.pc.createOffer();
	await p.pc.setLocalDescription(offer);
	signaling.send({ type: "offer", sdp: offer.sdp! });
}

function resetStats() {
	latest = emptyInput();
	hasInput = false;
	lastSeq = -1;
	lostOrLate = late = receivedThisSecond = packetsPerSec = 0;
	rttLast = NaN;
	latency.reset();
	route = "—";
}

function onData(buf: ArrayBuffer) {
	const type = msgType(buf);
	if (type === MSG_PONG) {
		rttLast = performance.now() - readPingTime(buf);
		latency.add(rttLast);
		return;
	}
	if (type !== MSG_INPUT || buf.byteLength !== INPUT_BYTES) return;

	const s = decodeInput(buf);
	if (s.seq <= lastSeq) {
		late++; // arrived after a newer packet: ignore it
		return;
	}
	if (lastSeq >= 0) lostOrLate += s.seq - lastSeq - 1;
	lastSeq = s.seq;
	latest = s;
	receivedThisSecond++;
	if (!hasInput) {
		hasInput = true;
		if (!invertTouched) invertBox.checked = (s.flags & FLAG_IOS) !== 0;
	}
}

// Ping 20×/s to measure round-trip time (one-way latency ≈ RTT / 2).
// 20 Hz gives the 1000 samples p99.9 needs in under a minute; each ping is only 16 bytes.
setInterval(() => {
	if (channel?.readyState === "open") channel.send(encodePing(performance.now()));
}, 50);

setInterval(async () => {
	packetsPerSec = receivedThisSecond;
	receivedThisSecond = 0;
	if (peer) route = await describeRoute(peer.pc);
}, 1000);

// ---------- rendering ----------
let up: Vec3 = [0, 1, 0];

const fmt = (n: number, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "—");
const pct = (n: number) => `${Math.round(n * 100)}%`;

function frame() {
	requestAnimationFrame(frame);
	const connected = channel?.readyState === "open";
	pairPanel.classList.toggle("hidden", connected);

	if (hasInput) {
		const target = gravityUp(latest.accelG, invertBox.checked);
		if (target) up = lerpNormalize(up, target, 0.35); // light smoothing
	}
	// Show only the rotation within the screen plane (steering-wheel angle); ignore lean.
	// θ > 0 means the top edge turned left (counter-clockwise); CSS rotate() is clockwise-positive.
	const { inPlane } = tiltAngles(up);
	phone.style.transform = `rotate(${(-inPlane).toFixed(2)}deg)`;
	tiltText.textContent = `in-plane θ ${fmt(inPlane, 1)}°`;

	fillL.style.height = pct(latest.sliderL);
	fillR.style.height = pct(latest.sliderR);
	valL.textContent = pct(latest.sliderL);
	valR.textContent = pct(latest.sliderR);

	const [ax, ay, az] = latest.accel;
	const [gx, gy, gz] = latest.accelG;
	const [ra, rb, rg] = latest.gyro;
	const lat = latency.summary();
	graph.draw();
	const rows: [string, string][] = [
		["#link", ""],
		["signaling", sigStatus],
		["webrtc", rtcStatus],
		["route", route],
		["rtt last", `${fmt(rttLast, 1)} ms`],
		["packets/s", String(packetsPerSec)],
		["lost or late", String(lostOrLate)],
		["late (dropped)", String(late)],
		["seq", String(lastSeq < 0 ? "—" : lastSeq)],
		["#rtt (since connect)", ""],
		["samples", String(lat.n)],
		["avg", `${fmt(lat.avg, 1)} ms`],
		["p90", `${fmt(lat.p90, 1)} ms`],
		["p99", `${fmt(lat.p99, 1)} ms`],
		["p99.9", lat.n < 1000 ? `— (n<1000)` : `${fmt(lat.p999, 1)} ms`],
		["max", `${fmt(lat.max, 1)} ms`],
		["#sliders", ""],
		["left / right", `${fmt(latest.sliderL, 3)} / ${fmt(latest.sliderR, 3)}`],
		["#accel (m/s²)", ""],
		["x y z", `${fmt(ax)} ${fmt(ay)} ${fmt(az)}`],
		["#accel + gravity", ""],
		["x y z", `${fmt(gx)} ${fmt(gy)} ${fmt(gz)}`],
		["#gyro (°/s)", ""],
		["α β γ", `${fmt(ra, 1)} ${fmt(rb, 1)} ${fmt(rg, 1)}`],
		["sample interval", `${fmt(latest.interval, 1)} ms`]
	];
	statsBody.innerHTML = rows
		.map(([k, v]) =>
			k.startsWith("#")
				? `<tr class="section"><td colspan="2">${k.slice(1)}</td></tr>`
				: `<tr><td>${k}</td><td>${v}</td></tr>`
		)
		.join("");
}
requestAnimationFrame(frame);
