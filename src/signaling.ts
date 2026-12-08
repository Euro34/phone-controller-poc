import mqtt from "mqtt";

export type Role = "host" | "controller";

export type SignalMsg =
	| { type: "peer-joined" }
	| { type: "offer"; sdp: string }
	| { type: "answer"; sdp: string }
	| { type: "ice"; candidate: RTCIceCandidateInit };

export interface Signaling {
	send(msg: SignalMsg): void;
}

type OnMessage = (msg: SignalMsg) => void;
type OnStatus = (status: string) => void;

// Signaling is used only while the two devices set up the call. After the DataChannel
// opens, controller input goes directly between the devices.
//
// - `npm run dev`: a WebSocket relay inside the Vite dev server (server/signaling-plugin.ts).
//   It also swaps hidden ".local" ICE addresses for real LAN IPs.
// - Static build (GitHub Pages): there is no server of our own, so the messages go through
//   a public MQTT broker, on topics named after a random room code carried in the QR URL.
export function connectSignaling(role: Role, onMessage: OnMessage, onStatus: OnStatus): Signaling {
	return import.meta.env.DEV
		? connectDevServer(role, onMessage, onStatus)
		: connectBroker(role, getRoom(role), onMessage, onStatus);
}

// The address the phone opens: the Mac's LAN IP in dev, this site's own address otherwise.
export function controllerUrl(): string {
	if (import.meta.env.DEV) return __CONTROLLER_URL__;
	const url = new URL("controller.html", location.href);
	url.hash = `room=${getRoom("host")}`;
	return url.href;
}

// ---------- dev server relay ----------

function connectDevServer(role: Role, onMessage: OnMessage, onStatus: OnStatus): Signaling {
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

// ---------- public MQTT broker relay ----------

const BROKER_URL: string = import.meta.env.VITE_MQTT_URL || "wss://broker.emqx.io:8084/mqtt";
const TOPIC_PREFIX = "phone-controller-poc";

// The host makes a room code once and keeps it, so a reload doesn't invalidate the QR code
// the phone already scanned. The controller reads it from the URL: controller.html#room=<code>
function getRoom(role: Role): string {
	if (role === "controller") {
		return new URLSearchParams(location.hash.slice(1)).get("room") ?? "";
	}
	const KEY = "phone-controller-room";
	let room = localStorage.getItem(KEY);
	if (!room) {
		const bytes = crypto.getRandomValues(new Uint8Array(12));
		room = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
		localStorage.setItem(KEY, room);
	}
	return room;
}

// Presence on top of plain pub/sub, to reproduce the dev relay's "peer-joined":
// - the host announces "host-online" when it (re)connects;
// - the controller answers that, and also says "peer-joined" when it connects itself;
// - the host starts a fresh call on every "peer-joined".
type WireMsg = SignalMsg | { type: "host-online" };

function connectBroker(role: Role, room: string, onMessage: OnMessage, onStatus: OnStatus): Signaling {
	if (!room) {
		onStatus("no room code: scan the QR code again");
		return { send() {} };
	}

	const other: Role = role === "host" ? "controller" : "host";
	const inbox = `${TOPIC_PREFIX}/${room}/${role}`;
	const outbox = `${TOPIC_PREFIX}/${room}/${other}`;

	const client = mqtt.connect(BROKER_URL, { reconnectPeriod: 1000, connectTimeout: 10_000 });
	const publish = (msg: WireMsg) => {
		if (client.connected) client.publish(outbox, JSON.stringify(msg));
	};

	client.on("connect", () => {
		client.subscribe(inbox, err => {
			if (err) {
				onStatus(`subscribe failed: ${err.message}`);
				return;
			}
			onStatus("online");
			publish(role === "host" ? { type: "host-online" } : { type: "peer-joined" });
		});
	});
	client.on("reconnect", () => onStatus("offline, retrying…"));
	client.on("error", err => onStatus(`error: ${err.message}`));

	client.on("message", (_topic, payload) => {
		let msg: WireMsg;
		try {
			msg = JSON.parse(payload.toString()) as WireMsg;
		} catch {
			return;
		}
		if (msg.type === "host-online") publish({ type: "peer-joined" });
		else onMessage(msg);
	});

	return { send: publish };
}
