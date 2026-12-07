export type Role = "host" | "controller";

export type SignalMsg =
	| { type: "peer-joined" }
	| { type: "offer"; sdp: string }
	| { type: "answer"; sdp: string }
	| { type: "ice"; candidate: RTCIceCandidateInit };

export interface Signaling {
	send(msg: SignalMsg): void;
}

// WebSocket to the dev server, used only while the two devices are setting up the call.
export function connectSignaling(
	role: Role,
	onMessage: (msg: SignalMsg) => void,
	onStatus: (status: string) => void
): Signaling {
	let ws: WebSocket | null = null;

	const open = () => {
		const proto = location.protocol === "https:" ? "wss" : "ws";
		ws = new WebSocket(`${proto}://${location.host}/signal?role=${role}`);
		ws.onopen = () => onStatus("online");
		ws.onmessage = e => onMessage(JSON.parse(e.data as string) as SignalMsg);
		ws.onclose = () => {
			onStatus("offline, retrying…");
			setTimeout(open, 1000);
		};
	};
	open();

	return {
		send(msg) {
			if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
		}
	};
}
