import type { SignalMsg } from "./signaling";

// On the same LAN, "host" candidates (local IPs / .local mDNS names) are enough.
// The public STUN server is only a fallback for finding a route; it never carries data.
const RTC_CONFIG: RTCConfiguration = {
	iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

export interface Peer {
	pc: RTCPeerConnection;
	setRemote(desc: RTCSessionDescriptionInit): Promise<void>;
	addCandidate(c: RTCIceCandidateInit): Promise<void>;
	close(): void;
}

export function createPeer(send: (msg: SignalMsg) => void): Peer {
	const pc = new RTCPeerConnection(RTC_CONFIG);
	// ICE candidates can arrive before the remote description is set: queue them until then
	const pending: RTCIceCandidateInit[] = [];

	// A bad or stale candidate (e.g. from a previous call) must not stop the others
	const add = (c: RTCIceCandidateInit) =>
		pc.addIceCandidate(c).catch(err => console.warn("ICE candidate rejected", c.candidate, err));

	pc.onicecandidate = e => {
		if (e.candidate) send({ type: "ice", candidate: e.candidate.toJSON() });
	};

	return {
		pc,
		async setRemote(desc) {
			await pc.setRemoteDescription(desc);
			for (const c of pending.splice(0)) await add(c);
		},
		async addCandidate(c) {
			if (pc.remoteDescription) await add(c);
			else pending.push(c);
		},
		close() {
			pc.close();
		}
	};
}

// Which route did ICE pick? "host ↔ host" means a direct LAN connection.
export async function describeRoute(pc: RTCPeerConnection): Promise<string> {
	const stats = await pc.getStats();
	let pairId: string | undefined;
	stats.forEach(r => {
		if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
	});
	let pair: any;
	stats.forEach(r => {
		if (r.type !== "candidate-pair") return;
		// Firefox has no selectedCandidatePairId: fall back to the nominated, working pair
		if (r.id === pairId || (!pairId && r.nominated && r.state === "succeeded")) pair = r;
	});
	if (!pair) return "—";
	const local = stats.get(pair.localCandidateId);
	const remote = stats.get(pair.remoteCandidateId);
	return `${local?.candidateType} ↔ ${remote?.candidateType}`;
}
