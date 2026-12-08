import type { Role } from "./signaling";

// Pairing secrets and the 6-digit verification code.
//
// 1. The QR code carries a random room code and a 128-bit key in the URL *fragment*
//    (controller.html#room=…&key=…). Browsers never send the fragment to any server.
// 2. Every signaling message is encrypted and authenticated with that key (AES-GCM), so the
//    relay / public broker only ever sees ciphertext, and nobody without the QR code can
//    inject an offer, an answer or an ICE candidate.
// 3. When the DataChannel opens, both sides hash the two DTLS certificate fingerprints that
//    their own browser actually used into a 6-digit code. The phone shows it, the user types
//    it into the host. A man in the middle would have a different certificate on each leg,
//    so the two codes would not match. The code never travels over the network.

export interface Pairing {
	room: string;       // hex, names the broker topics
	key: Uint8Array<ArrayBuffer>; // 16 random bytes
}

const STORAGE_KEY = "phone-controller-pairing";

// The host keeps its pairing for the life of the tab (sessionStorage), so a reload doesn't
// invalidate the QR code the phone already scanned, but a new tab gets a fresh one.
export function hostPairing(): Pairing {
	const stored = sessionStorage.getItem(STORAGE_KEY);
	const parsed = stored ? parseFragment(stored) : null;
	if (parsed) return parsed;
	const p: Pairing = {
		room: toHex(crypto.getRandomValues(new Uint8Array(12))),
		key: crypto.getRandomValues(new Uint8Array(16))
	};
	sessionStorage.setItem(STORAGE_KEY, toFragment(p));
	return p;
}

// Forget the host's pairing: the next page load makes a new QR code.
export function resetHostPairing(): void {
	sessionStorage.removeItem(STORAGE_KEY);
}

// The controller reads its pairing from its own URL fragment.
export function controllerPairing(): Pairing | null {
	return parseFragment(location.hash.slice(1));
}

export function toFragment(p: Pairing): string {
	return `room=${p.room}&key=${toBase64Url(p.key)}`;
}

function parseFragment(s: string): Pairing | null {
	const q = new URLSearchParams(s);
	const room = q.get("room") ?? "";
	const key = fromBase64Url(q.get("key") ?? "");
	if (!/^[0-9a-f]{24}$/.test(room) || key?.length !== 16) return null;
	return { room, key };
}

// ---------- sealed signaling messages ----------

// Messages older than this are rejected, and IVs seen within it are remembered, so a recorded
// message can't be replayed (e.g. an old "peer-joined" to keep restarting the call).
// Generous, because phone and computer clocks can disagree by a few seconds.
const MAX_AGE_MS = 5 * 60_000;

interface Envelope<T> {
	from: Role;
	t: number;   // sender's Date.now()
	msg: T;
}

export interface Sealer<T> {
	seal(msg: T): Promise<string>;
	// null: not from the other side, tampered, stale or replayed
	open(data: string): Promise<T | null>;
}

export async function makeSealer<T>(pairing: Pairing, role: Role): Promise<Sealer<T>> {
	const key = await crypto.subtle.importKey("raw", pairing.key, "AES-GCM", false, ["encrypt", "decrypt"]);
	const seen = new Map<string, number>(); // IV → time received

	return {
		async seal(msg) {
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const body: Envelope<T> = { from: role, t: Date.now(), msg };
			const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encode(JSON.stringify(body)));
			return toBase64Url(concat(iv, new Uint8Array(ct)));
		},
		async open(data) {
			const bytes = fromBase64Url(data);
			if (!bytes || bytes.length < 12 + 16) return null;
			const iv = bytes.subarray(0, 12);
			let body: Envelope<T>;
			try {
				const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes.subarray(12));
				body = JSON.parse(new TextDecoder().decode(pt)) as Envelope<T>;
			} catch {
				return null; // wrong key or tampered
			}
			// Our own message bounced back to us (both roles share one key)
			if (body.from === role) return null;
			const now = Date.now();
			if (Math.abs(now - body.t) > MAX_AGE_MS) return null;
			const ivKey = toHex(iv);
			if (seen.has(ivKey)) return null;
			seen.set(ivKey, now);
			for (const [k, at] of seen) if (now - at > 2 * MAX_AGE_MS) seen.delete(k);
			return body.msg;
		}
	};
}

// ---------- verification code ----------

// "a=fingerprint:sha-256 AB:CD:…" from an SDP
function fingerprint(sdp: string | undefined): string | null {
	const m = sdp?.match(/^a=fingerprint:(\S+) (\S+)/m);
	return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : null;
}

// The 6-digit code both sides compute independently once the call is up.
// Our own fingerprint comes from our local description; the other side's from the remote
// description, which the browser enforces: DTLS fails if the peer's certificate doesn't match it.
// The pairing key is mixed in too, so only someone who has the QR code could even try to
// search for a certificate that happens to give the same code.
export async function verificationCode(pc: RTCPeerConnection, role: Role, pairing: Pairing): Promise<string | null> {
	const local = fingerprint(pc.localDescription?.sdp);
	const remote = fingerprint(pc.remoteDescription?.sdp);
	if (!local || !remote) return null;
	const [hostFp, controllerFp] = role === "host" ? [local, remote] : [remote, local];
	const input = concat(encode(`phone-controller-poc sas v1\n${hostFp}\n${controllerFp}\n`), pairing.key);
	const hash = new DataView(await crypto.subtle.digest("SHA-256", input));
	return String(hash.getUint32(0) % 1_000_000).padStart(6, "0");
}

// ---------- bytes ----------

const encode = (s: string) => new TextEncoder().encode(s);

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(a.length + b.length);
	out.set(a);
	out.set(b, a.length);
	return out;
}

function toHex(b: Uint8Array): string {
	return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(b: Uint8Array): string {
	return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
	try {
		const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
		return Uint8Array.from(bin, c => c.charCodeAt(0));
	} catch {
		return null;
	}
}
