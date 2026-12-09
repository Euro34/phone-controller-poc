// Pairing without any server.
//
// A WebRTC connection needs both sides to know the other's ICE credentials (ufrag + password),
// its DTLS certificate fingerprint and at least one address. Normally a signaling server carries
// those; here the user carries them:
//
// - Host → phone: the QR code. Its URL fragment (controller.html#u=…&p=…&f=…&c=…) holds the host's
//   credentials, fingerprint and IP:port. Browsers never send the fragment to a server.
// - Phone → host: a short text code the user copies (or the host scans as a QR code). It holds only
//   the phone's credentials and fingerprint. No address is needed: the phone starts the
//   connectivity checks, and the host learns the phone's address from them.
//
// Both sides then rebuild a full SDP from those few fields (offerSdp / answerSdp).
//
// Security: each side learns the other's certificate fingerprint over a channel an attacker
// can't change (the user's own eyes and hands), and DTLS refuses any certificate that doesn't
// match it. A man in the middle can't complete the handshake, so no extra verification code
// is needed. The phone's code isn't secret: anyone can read it, but only the host that made the
// matching QR code can use it, and only once.

export interface Address {
	ip: string;
	port: number;
}

interface IceParams {
	ufrag: string;
	pwd: string;
	fingerprint: string; // sha-256, "AB:CD:…" (32 bytes)
}

export interface Offer extends IceParams {
	candidates: Address[];
}

export interface Answer extends IceParams {
	setup: "active" | "passive";
}

// The fields we need from a browser-generated SDP
export interface SdpInfo extends IceParams {
	setup: string;
	mid: string;
	candidates: { address: string; port: number }[];
}

export function readSdp(sdp: string): SdpInfo | null {
	const line = (name: string) => sdp.match(new RegExp(`^a=${name}:(.+?)\\s*$`, "m"))?.[1];
	const ufrag = line("ice-ufrag");
	const pwd = line("ice-pwd");
	const fp = line("fingerprint")?.split(" ");
	if (!ufrag || !pwd || fp?.[0].toLowerCase() !== "sha-256" || !fp[1]) return null;
	const candidates: SdpInfo["candidates"] = [];
	// "a=candidate:<foundation> <component> <proto> <priority> <address> <port> typ <type> …"
	for (const m of sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)) {
		candidates.push({ address: m[1], port: Number(m[2]) });
	}
	return {
		ufrag,
		pwd,
		fingerprint: fp[1].toUpperCase(),
		setup: line("setup") ?? "",
		mid: line("mid") ?? "0",
		candidates
	};
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export const isIPv4 = (s: string) => IPV4.test(s);

// The real IPv4 addresses the browser put in its candidates. Usually none: browsers hide local
// IPs behind random "<uuid>.local" mDNS names, unless the page already has camera/mic access
// (or the browser is configured not to).
export function realIps(info: SdpInfo): string[] {
	return [...new Set(info.candidates.map(c => c.address).filter(a => isIPv4(a) && !a.startsWith("127.")))];
}

// The host's offer, reduced to what goes in the QR code.
// `ips` replace the .local names: the phone usually can't resolve them (many networks block
// multicast DNS), and without a server nothing else can tell the phone the host's address.
// There can be several: the Wi-Fi address, plus the USB one when the phone is tethered by cable.
// We can't tell which .local name (one per network interface, or a single one for a socket bound
// to every interface, as Chrome does before the page has camera access) belongs to which IP, so
// every port is paired with every IP; checks to the wrong pairs just go unanswered, and ICE uses
// whichever answers.
export const MAX_CANDIDATES = 8;

export function makeOffer(info: SdpInfo, ips: string[]): Offer | null {
	const seen = new Set<string>();
	const candidates: Address[] = [];
	for (const c of info.candidates) {
		const addrs = isIPv4(c.address) ? [c.address] : c.address.endsWith(".local") ? ips : [];
		for (const addr of addrs) {
			if (addr.startsWith("127.") || seen.has(`${addr}:${c.port}`)) continue;
			seen.add(`${addr}:${c.port}`);
			candidates.push({ ip: addr, port: c.port });
		}
	}
	if (!candidates.length) return null;
	// Each one adds ~22 characters to the QR code
	return { ufrag: info.ufrag, pwd: info.pwd, fingerprint: info.fingerprint, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

// "192.168.1.23, 172.20.10.2" → the valid, distinct IPv4 addresses, in order
export function parseIps(text: string): string[] {
	return [...new Set(text.split(/[\s,;]+/).filter(isIPv4))];
}

// ---------- Host → phone: the QR code's URL fragment ----------

export function offerToFragment(o: Offer): string {
	return new URLSearchParams({
		u: o.ufrag,
		p: o.pwd,
		f: fingerprintToBase64(o.fingerprint),
		c: o.candidates.map(c => `${c.ip}:${c.port}`).join(",")
	}).toString();
}

export function offerFromFragment(fragment: string): Offer | null {
	const q = new URLSearchParams(fragment);
	const ice = iceParams(q.get("u"), q.get("p"), q.get("f"));
	if (!ice) return null;
	const candidates: Address[] = [];
	for (const c of (q.get("c") ?? "").split(",")) {
		const [ip, port] = c.split(":");
		const n = Number(port);
		if (isIPv4(ip ?? "") && Number.isInteger(n) && n > 0 && n < 65536) candidates.push({ ip, port: n });
	}
	return candidates.length ? { ...ice, candidates } : null;
}

// The offer as the phone's browser needs it. The mid is fixed at "0" here, so the phone's
// answer uses "0" too; the host swaps in its own mid when it rebuilds that answer.
export function offerSdp(o: Offer): string {
	return sdpLines([
		...sessionHeader("0"),
		...o.candidates.map((c, i) => `a=candidate:${i + 1} 1 udp ${2122260223 - i} ${c.ip} ${c.port} typ host`),
		"a=end-of-candidates",
		...iceLines(o),
		"a=setup:actpass",
		"a=mid:0",
		...sctpLines()
	]);
}

// ---------- phone → host: the code the user copies ----------

// "<a|p>.<ufrag>.<pwd>.<fingerprint>". "." can't appear in a ufrag or password (ICE allows only
// letters, digits, "+" and "/"), nor in base64url. About 75 characters with Chrome or Safari.
export function encodeAnswer(info: SdpInfo): string {
	const setup = info.setup === "passive" ? "p" : "a";
	return [setup, info.ufrag, info.pwd, fingerprintToBase64(info.fingerprint)].join(".");
}

export function decodeAnswer(code: string): Answer | null {
	const parts = code.replace(/\s+/g, "").split(".");
	if (parts.length !== 4 || (parts[0] !== "a" && parts[0] !== "p")) return null;
	const ice = iceParams(parts[1], parts[2], parts[3]);
	return ice && { ...ice, setup: parts[0] === "p" ? "passive" : "active" };
}

// The phone's answer as the host's browser needs it. No candidates: the host learns the phone's
// address from the phone's connectivity checks (a "peer-reflexive" candidate).
export function answerSdp(a: Answer, mid: string): string {
	return sdpLines([
		...sessionHeader(mid),
		...iceLines(a),
		`a=setup:${a.setup}`,
		`a=mid:${mid}`,
		...sctpLines()
	]);
}

// ---------- SDP building blocks ----------

function sessionHeader(mid: string): string[] {
	return [
		"v=0",
		`o=- ${Math.floor(Math.random() * 1e15)} 2 IN IP4 127.0.0.1`,
		"s=-",
		"t=0 0",
		`a=group:BUNDLE ${mid}`,
		"m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
		"c=IN IP4 0.0.0.0"
	];
}

const iceLines = (p: IceParams) => [`a=ice-ufrag:${p.ufrag}`, `a=ice-pwd:${p.pwd}`, `a=fingerprint:sha-256 ${p.fingerprint}`];

// Every browser uses SCTP port 5000. The max message size is what we accept; ours are 56 bytes.
const sctpLines = () => ["a=sctp-port:5000", "a=max-message-size:262144"];

const sdpLines = (lines: string[]) => lines.join("\r\n") + "\r\n";

// ICE: ufrag ≥ 4 and password ≥ 22 characters, from letters, digits, "+" and "/" (RFC 8839)
function iceParams(ufrag: string | null | undefined, pwd: string | null | undefined, fp: string | null | undefined): IceParams | null {
	if (!ufrag || !/^[A-Za-z0-9+/]{4,256}$/.test(ufrag)) return null;
	if (!pwd || !/^[A-Za-z0-9+/]{22,256}$/.test(pwd)) return null;
	const fingerprint = fp ? fingerprintFromBase64(fp) : null;
	return fingerprint ? { ufrag, pwd, fingerprint } : null;
}

// "AB:CD:…" (95 characters) ⇄ base64url (43 characters)
function fingerprintToBase64(fp: string): string {
	return toBase64Url(Uint8Array.from(fp.split(":"), h => parseInt(h, 16)));
}

function fingerprintFromBase64(s: string): string | null {
	const bytes = fromBase64Url(s);
	if (bytes?.length !== 32) return null;
	return Array.from(bytes, b => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
}

function toBase64Url(b: Uint8Array): string {
	return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
	try {
		const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
		return Uint8Array.from(bin, c => c.charCodeAt(0));
	} catch {
		return null;
	}
}
