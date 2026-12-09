import QRCode from "qrcode";
import "./shared.css";
import "./host.css";
import {
	answerSdp, decodeAnswer, makeOffer, offerToFragment, parseIps, readSdp, realIps,
	type Offer, type SdpInfo
} from "./pairing";
import { createPeer, describeRoute, gatheringDone } from "./rtc";
import {
	decodeInput, emptyInput, encodePing, msgType, readPingTime,
	FLAG_IOS, FLAG_MOTION, INPUT_BYTES, MSG_INPUT, MSG_PONG, type InputState, type Vec3
} from "./protocol";
import { SampleGraph, Samples } from "./latency";
import { gravityUp, tiltAngles } from "./tilt";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const pairPanel = $("pair");
const qrCanvas = $<HTMLCanvasElement>("qr");
const qrMsg = $("qr-msg");
const urlText = $("url");
const copyUrlBtn = $<HTMLButtonElement>("copy-url");
const ipRow = $("ip-row");
const ipInput = $<HTMLInputElement>("ip");
const answerBox = $<HTMLTextAreaElement>("answer");
const scanBtn = $<HTMLButtonElement>("scan");
const video = $<HTMLVideoElement>("cam");
const answerMsg = $("answer-msg");
const newQrBtn = $("new-qr");
const phone = $("phone");
const fillL = $("fill-left"), fillR = $("fill-right");
const valL = $("val-left"), valR = $("val-right");
const tiltText = $("tilt");
const tiltFill = $("tilt-fill");
const invertBox = $<HTMLInputElement>("invert");
const statsBody = $("stats-body");
const latency = new Samples();   // round-trip time of the pings
const intervals = new Samples(); // time between input packets arriving
const latencyGraph = new SampleGraph($<HTMLCanvasElement>("latency-graph"), latency,
	{ label: "RTT ms", empty: "waiting for pongs…", color: "#338ced" });
const intervalGraph = new SampleGraph($<HTMLCanvasElement>("interval-graph"), intervals,
	{ label: "Δt ms", empty: "waiting for sensor input…", color: "#3fb950" });
$("latency-reset").addEventListener("click", () => latency.reset());
$("interval-reset").addEventListener("click", () => intervals.reset());

// ---------- connection ----------
let pc: RTCPeerConnection | null = null;
let channel: RTCDataChannel | null = null;
let local: SdpInfo | null = null; // our offer, once all candidates are in
let answered = false;             // a code was applied: an offer takes only one answer
let rtcStatus = "waiting for phone";
let route = "—";

// ---------- latest input + link stats ----------
let latest: InputState = emptyInput();
let hasInput = false;
// The controller resets seq on channel open and increments before each send, so the
// first packet is seq 1 and lastSeq is also the number of packets the phone has sent.
let lastSeq = 0;
let gaps = 0, late = 0, receivedThisSecond = 0, packetsPerSec = 0;
// Snapshot taken every second, to compute the loss rate over the last second
let prevSeq = 0, prevLost = 0, lossPerSec = NaN;
let rttLast = NaN;
// Arrival time and flags of the last accepted input packet, for the packet interval
let lastArrival = NaN, lastFlags = 0, intervalLast = NaN;
let invertTouched = false;
invertBox.addEventListener("change", () => (invertTouched = true));

// One session = one offer = one QR code. It ends when the phone disconnects or the user asks
// for a new QR code, because the phone's code only fits the offer it was made from.
async function newSession(notice = "") {
	pc?.close();
	stopCamera();
	resetStats();
	local = null;
	answered = false;
	answerBox.value = "";
	answerBox.disabled = false;
	answerMsg.textContent = notice;
	newQrBtn.hidden = true;
	rtcStatus = "waiting for phone";

	const p = createPeer();
	pc = p;
	p.onconnectionstatechange = () => {
		if (pc !== p) return;
		rtcStatus = p.connectionState;
		if (p.connectionState === "failed") void newSession("The connection failed. Scan the new QR code.");
	};

	// ordered:false + maxRetransmits:0 → behaves like UDP. A lost packet is skipped,
	// and newer input is never stuck waiting behind a retransmission.
	const ch = p.createDataChannel("input", { ordered: false, maxRetransmits: 0 });
	ch.binaryType = "arraybuffer";
	ch.onmessage = e => onData(e.data as ArrayBuffer);
	ch.onclose = () => {
		// The phone reloaded or closed its page: its side of this offer is gone
		if (pc === p) void newSession("The phone disconnected. Scan the new QR code.");
	};
	channel = ch;

	await p.setLocalDescription(await p.createOffer());
	await gatheringDone(p);
	if (pc !== p) return; // replaced meanwhile
	local = readSdp(p.localDescription?.sdp ?? "");
	if (!local) {
		qrMsg.textContent = "This browser's offer has no sha-256 fingerprint.";
		return;
	}
	showQr();
}

// ---------- step 1: the QR code ----------

const IP_KEY = "phone-controller-ip";
// This device's IPs (Wi-Fi, and USB when the phone is tethered by cable), from (in order) this
// page's #ip= fragment, `npm run dev` / `vite preview` (they inject them), or what was typed here
// last time. The address this page was opened at goes first: it's the one the controller URL uses
// locally (controllerUrl), so opening the host page at its USB address makes a QR code that works
// with the phone on USB only.
const served = window.__LAN_IPS__ ?? [];
const servedFirst = served.includes(location.hostname) ? [location.hostname, ...served] : served;
ipInput.value = [
	new URLSearchParams(location.hash.slice(1)).get("ip") ?? "",
	servedFirst.join(", "),
	localStorage.getItem(IP_KEY) ?? ""
].map(parseIps).find(ips => ips.length)?.join(", ") ?? "";

ipInput.addEventListener("input", () => {
	const ips = parseIps(ipInput.value);
	if (ips.length) {
		localStorage.setItem(IP_KEY, ips.join(","));
		history.replaceState(null, "", `#ip=${ips.join(",")}`); // bookmarkable
	}
	showQr();
});

function showQr() {
	if (!local) return;
	// Browsers normally hide local IPs behind random .local names (src/pairing.ts: makeOffer).
	// If this one shows real addresses, they are all the phone needs.
	const needIp = realIps(local).length === 0;
	ipRow.hidden = !needIp;
	const offer = makeOffer(local, parseIps(ipInput.value));
	qrCanvas.hidden = !offer;
	urlText.textContent = "";
	copyUrlBtn.hidden = !offer;
	if (!offer) {
		qrMsg.textContent = needIp ? "Enter this device's IP below to make the QR code." : "This browser found no local address.";
		return;
	}
	qrMsg.textContent = "";
	const url = controllerUrl(offer);
	urlText.textContent = url;
	void QRCode.toCanvas(qrCanvas, url, { width: 200, margin: 1 });
}

// GitHub Pages: controller.html next to this page (the phone loads it over Wi-Fi or mobile data,
// even when the connection itself goes over USB). `npm run dev` / `vite preview`: the same, but on a
// LAN IP, since this device may have opened this page as localhost, which the phone can't reach.
// That's the first IP in the field that the server listens on, so the user picks Wi-Fi or USB by
// order.
function controllerUrl(offer: Offer): string {
	const url = new URL("controller.html", location.href);
	const lanIp = parseIps(ipInput.value).find(ip => served.includes(ip)) ?? served[0];
	if (lanIp) url.hostname = lanIp;
	url.hash = offerToFragment(offer);
	return url.href;
}

// For opening the controller some other way than the camera (send it to the phone, or test with a
// second tab on this device).
copyUrlBtn.addEventListener("click", async () => {
	const url = urlText.textContent ?? "";
	try {
		await navigator.clipboard.writeText(url);
	} catch {
		// Clipboard access refused (or not HTTPS): copy a selection instead
		const range = document.createRange();
		range.selectNodeContents(urlText);
		getSelection()?.removeAllRanges();
		getSelection()?.addRange(range);
		document.execCommand("copy");
	}
	copyUrlBtn.textContent = "Copied";
	setTimeout(() => (copyUrlBtn.textContent = "Copy link"), 1500);
});

// ---------- step 2: the phone's code, typed/pasted or scanned ----------

answerBox.addEventListener("input", () => void applyAnswer(answerBox.value));

async function applyAnswer(text: string) {
	const p = pc;
	if (answered || !p || !local) return;
	const answer = decodeAnswer(text);
	if (!answer) {
		answerMsg.textContent = text.trim() ? "That isn't a complete code yet." : "";
		return;
	}
	answered = true;
	answerBox.value = text.trim();
	answerBox.disabled = true;
	stopCamera();
	answerMsg.textContent = "Connecting…";
	try {
		await p.setRemoteDescription({ type: "answer", sdp: answerSdp(answer, local.mid) });
	} catch (err) {
		answerMsg.textContent = `The browser rejected that code: ${err}`;
		newQrBtn.hidden = false;
		return;
	}
	// The host can't start the connection itself (it doesn't know the phone's address), and with no
	// remote candidates its browser may never report "failed". The phone checks every few seconds.
	setTimeout(() => {
		if (pc !== p || channel?.readyState === "open") return;
		answerMsg.textContent = "Not connected after 15 s. Check the IP and that both devices are on the same "
			+ "Wi-Fi (some networks block devices from reaching each other) or connected by USB tethering, and that "
			+ "the code came from this QR code.";
		newQrBtn.hidden = false;
	}, 15_000);
}

newQrBtn.addEventListener("click", () => void newSession());

// The camera is asked for only when the user clicks: pasting the code needs no permission.
let stream: MediaStream | null = null;
let scanTimer = 0;
let jsQR: typeof import("jsqr").default | null = null; // loaded on first scan: most people paste
const scanCanvas = document.createElement("canvas");
const scanCtx = scanCanvas.getContext("2d", { willReadFrequently: true })!;

scanBtn.addEventListener("click", () => (stream ? stopCamera() : void startCamera()));

async function startCamera() {
	try {
		jsQR ??= (await import("jsqr")).default;
		stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } }, audio: false });
	} catch (err) {
		answerMsg.textContent = `Couldn't start the camera: ${(err as Error).message}. Paste the code instead.`;
		return;
	}
	video.srcObject = stream;
	video.hidden = false;
	scanBtn.textContent = "Stop camera";
	answerMsg.textContent = "Hold the phone's QR code up to the camera.";
	await video.play();
	scan();
}

function scan() {
	if (!stream || !jsQR) return;
	if (video.videoWidth) {
		// 640 px wide is plenty for a QR code held up to the camera, and keeps decoding fast
		const w = Math.min(640, video.videoWidth);
		const h = Math.round((video.videoHeight * w) / video.videoWidth);
		scanCanvas.width = w;
		scanCanvas.height = h;
		scanCtx.drawImage(video, 0, 0, w, h);
		const found = jsQR(scanCtx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
		if (found && decodeAnswer(found.data)) {
			answerBox.value = found.data;
			void applyAnswer(found.data);
			return;
		}
	}
	scanTimer = window.setTimeout(scan, 150);
}

function stopCamera() {
	clearTimeout(scanTimer);
	stream?.getTracks().forEach(t => t.stop());
	stream = null;
	video.srcObject = null;
	video.hidden = true;
	scanBtn.textContent = "Scan the phone's QR code with the camera";
}

function resetStats() {
	latest = emptyInput();
	hasInput = false;
	lastSeq = gaps = late = receivedThisSecond = packetsPerSec = 0;
	prevSeq = prevLost = 0;
	lossPerSec = NaN;
	rttLast = NaN;
	lastArrival = intervalLast = NaN;
	lastFlags = 0;
	latency.reset();
	intervals.reset();
	route = "—";
}

void newSession();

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
		late++; // arrived after a newer packet (its seq was already counted as a gap): ignore it
		return;
	}
	gaps += s.seq - lastSeq - 1;
	lastSeq = s.seq;
	const now = performance.now();
	if (s.flags & lastFlags & FLAG_MOTION) {
		intervalLast = now - lastArrival;
		intervals.add(intervalLast, now);
	}
	lastArrival = now;
	lastFlags = s.flags;
	latest = s;
	receivedThisSecond++;
	if (!hasInput) {
		hasInput = true;
		if (!invertTouched) invertBox.checked = (s.flags & FLAG_IOS) !== 0;
	}
}

// Never arrived. A late packet was first counted as a gap, then turned up: it is not lost.
const lostCount = () => Math.max(0, gaps - late);

// Ping 20×/s to measure round-trip time (one-way latency ≈ RTT / 2).
// 20 Hz gives the 1000 samples p99.9 needs in under a minute; each ping is only 16 bytes.
setInterval(() => {
	if (channel?.readyState === "open") channel.send(encodePing(performance.now()));
}, 50);

setInterval(async () => {
	packetsPerSec = receivedThisSecond;
	receivedThisSecond = 0;
	const lost = lostCount(), sent = lastSeq - prevSeq;
	lossPerSec = sent > 0 ? Math.max(0, lost - prevLost) / sent : NaN;
	prevSeq = lastSeq;
	prevLost = lost;
	if (pc && channel?.readyState === "open") route = await describeRoute(pc);
}, 1000);

// ---------- rendering ----------
let up: Vec3 = [0, 1, 0];

const fmt = (n: number, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "—");
const pct = (n: number) => `${Math.round(n * 100)}%`;
const lossPct = (n: number) => (Number.isFinite(n) ? `${(n * 100).toFixed(2)}%` : "—");

function frame() {
	requestAnimationFrame(frame);
	const open = channel?.readyState === "open";
	pairPanel.classList.toggle("hidden", open);

	if (hasInput) {
		const target = gravityUp(latest.accelG, invertBox.checked);
		if (target) up = target; // no smoothing: show the latest sample as-is
	}
	// Show only the rotation within the screen plane (steering-wheel angle); ignore lean.
	// θ > 0 means the top edge turned left (counter-clockwise); CSS rotate() is clockwise-positive.
	const { inPlane } = tiltAngles(up);
	phone.style.transform = `rotate(${(-inPlane).toFixed(2)}deg)`;
	tiltText.textContent = `in-plane θ ${fmt(inPlane, 1)}°`;
	// Bar centered on θ = 90° (landscape, top edge to the left), spanning 180° (left end) to 0° (right
	// end), so turning the phone counter-clockwise ("steer left") grows the fill to the left.
	// atan2 wraps at ±180°; shift the wrap to -90° so turning past 180° doesn't jump to the right end.
	const wheel = inPlane < -90 ? inPlane + 360 : inPlane;
	const pos = Math.min(1, Math.max(0, (180 - wheel) / 180)); // 0 = left end, 0.5 = 90°, 1 = right end
	tiltFill.style.left = `${(Math.min(pos, 0.5) * 100).toFixed(2)}%`;
	tiltFill.style.width = `${(Math.abs(pos - 0.5) * 100).toFixed(2)}%`;

	fillL.style.height = pct(latest.sliderL);
	fillR.style.height = pct(latest.sliderR);
	valL.textContent = pct(latest.sliderL);
	valR.textContent = pct(latest.sliderR);

	const [ax, ay, az] = latest.accel;
	const [gx, gy, gz] = latest.accelG;
	const [ra, rb, rg] = latest.gyro;
	const lat = latency.summary();
	const iv = intervals.summary();
	const lost = lostCount();
	latencyGraph.draw();
	intervalGraph.draw();
	const rows: [string, string][] = [
		["#link", ""],
		["webrtc", rtcStatus],
		["route", route],
		["rtt last", `${fmt(rttLast, 1)} ms`],
		["packets/s", String(packetsPerSec)],
		["seq (sent by phone)", hasInput ? String(lastSeq) : "—"],
		["lost", `${lost} (${lossPct(lastSeq ? lost / lastSeq : NaN)})`],
		["late (dropped)", `${late} (${lossPct(lastSeq ? late / lastSeq : NaN)})`],
		["loss last 1 s", lossPct(lossPerSec)],
		["#rtt (since connect)", ""],
		["samples", String(lat.n)],
		["avg", `${fmt(lat.avg, 1)} ms`],
		["p90", `${fmt(lat.p90, 1)} ms`],
		["p99", `${fmt(lat.p99, 1)} ms`],
		["p99.9", lat.n < 1000 ? `— (n<1000)` : `${fmt(lat.p999, 1)} ms`],
		["max", `${fmt(lat.max, 1)} ms`],
		["#packet interval (since sensors on)", ""],
		["last", `${fmt(intervalLast, 1)} ms`],
		["samples", String(iv.n)],
		["avg", `${fmt(iv.avg, 1)} ms (${fmt(1000 / iv.avg, 0)} Hz)`],
		["p90", `${fmt(iv.p90, 1)} ms`],
		["p99", `${fmt(iv.p99, 1)} ms`],
		["p99.9", iv.n < 1000 ? `— (n<1000)` : `${fmt(iv.p999, 1)} ms`],
		["max", `${fmt(iv.max, 1)} ms`],
		["#sliders", ""],
		["left / right", `${fmt(latest.sliderL, 3)} / ${fmt(latest.sliderR, 3)}`],
		["#accel (m/s²)", ""],
		["x y z", `${fmt(ax)} ${fmt(ay)} ${fmt(az)}`],
		["#accel + gravity", ""],
		["x y z", `${fmt(gx)} ${fmt(gy)} ${fmt(gz)}`],
		["#gyro (°/s)", ""],
		["α β γ", `${fmt(ra, 1)} ${fmt(rb, 1)} ${fmt(rg, 1)}`],
		["sensor interval (phone)", `${fmt(latest.interval, 1)} ms`]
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
