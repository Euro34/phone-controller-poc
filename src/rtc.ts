// No ICE servers: the devices are on the same LAN and reach each other with "host" candidates
// (local addresses). A STUN server would only find the public address, which is no use between
// two devices behind the same router, and the point of this setup is to need no outside service.
const RTC_CONFIG: RTCConfiguration = { iceServers: [] };

export function createPeer(): RTCPeerConnection {
	return new RTCPeerConnection(RTC_CONFIG);
}

// There is no way to send candidates as they trickle in, so the host waits for all of them
// before making the QR code. With no ICE servers this takes a few milliseconds; the timeout
// only guards against a browser that never reports "complete".
export function gatheringDone(pc: RTCPeerConnection, timeoutMs = 3000): Promise<void> {
	return new Promise(resolve => {
		if (pc.iceGatheringState === "complete") return resolve();
		const done = () => {
			pc.removeEventListener("icegatheringstatechange", check);
			resolve();
		};
		const check = () => pc.iceGatheringState === "complete" && done();
		pc.addEventListener("icegatheringstatechange", check);
		setTimeout(done, timeoutMs);
	});
}

// Which route did ICE pick? "host ↔ prflx" is the direct LAN connection: the host learns the
// phone's address from its checks (a peer-reflexive candidate), since the phone sends none.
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
