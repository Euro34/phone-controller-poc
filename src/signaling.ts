import mqtt from "mqtt";
import { makeSealer, toFragment, type Pairing } from "./pairing";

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
// - Static build (GitHub Pages): there is no server of our own, so the messages go through
//   a public MQTT broker, on topics named after the random room code carried in the QR URL.
//
// Either way, every message between host and controller is encrypted with the pairing key
// (src/pairing.ts): the relay and the broker only pass ciphertext along.
export function connectSignaling(role: Role, pairing: Pairing | null, onMessage: OnMessage, onStatus: OnStatus): Signaling {
	if (!pairing) {
		onStatus("no pairing key: scan the QR code again");
		return { send() {} };
	}
	const sealer = makeSealer<WireMsg>(pairing, role);

	// Encrypting and decrypting are async: chain them so messages keep their order
	// (an ICE candidate must not overtake the offer it belongs to).
	let outChain = Promise.resolve();
	let inChain = Promise.resolve();
	const seal = (msg: WireMsg, deliver: (data: string) => void) => {
		outChain = outChain
			.then(async () => deliver(await (await sealer).seal(msg)))
			.catch(err => console.error("seal failed", err));
	};
	const open = (data: string, handle: (msg: WireMsg) => void) => {
		inChain = inChain
			.then(async () => {
				const msg = await (await sealer).open(data);
				if (msg) handle(msg);
				else console.warn("dropped a signaling message that failed to decrypt or was stale/replayed");
			})
			.catch(err => console.error("signaling message handler failed", err));
	};

	return import.meta.env.DEV
		? connectDevServer(role, seal, open, onMessage, onStatus)
		: connectBroker(role, pairing.room, seal, open, onMessage, onStatus);
}

// The address the phone opens: the Mac's LAN IP in dev, this site's own address otherwise.
// The pairing goes in the fragment, which the browser never sends to a server.
export function controllerUrl(pairing: Pairing): string {
	const url = new URL(import.meta.env.DEV ? __CONTROLLER_URL__ : new URL("controller.html", location.href));
	url.hash = toFragment(pairing);
	return url.href;
}

// Presence on top of plain pub/sub, to reproduce the dev relay's "peer-joined":
// - the host announces "host-online" when it (re)connects;
// - the controller answers that, and also says "peer-joined" when it connects itself;
// - the host starts a fresh call on every "peer-joined".
type WireMsg = SignalMsg | { type: "host-online" };

type Seal = (msg: WireMsg, deliver: (data: string) => void) => void;
type Open = (data: string, handle: (msg: WireMsg) => void) => void;

// ---------- dev server relay ----------

// Messages from the relay itself (plain JSON). Everything else is ciphertext between the pages.
type RelayMsg = { type: "peer-joined" } | { type: "your-ip"; ip: string };

function connectDevServer(role: Role, seal: Seal, open: Open, onMessage: OnMessage, onStatus: OnStatus): Signaling {
	let ws: WebSocket | null = null;
	let myIp: string | null = null;

	const connect = () => {
		const proto = location.protocol === "https:" ? "wss" : "ws";
		ws = new WebSocket(`${proto}://${location.host}/signal?role=${role}`);
		ws.onopen = () => onStatus("online");
		ws.onmessage = e => {
			const data = e.data as string;
			if (data.startsWith("{")) {
				const msg = JSON.parse(data) as RelayMsg;
				if (msg.type === "your-ip") myIp = msg.ip;
				else onMessage(msg);
				return;
			}
			open(data, msg => {
				if (msg.type !== "host-online") onMessage(msg);
			});
		};
		ws.onclose = () => {
			onStatus("offline, retrying…");
			setTimeout(connect, 1000);
		};
	};
	connect();

	return {
		send(msg) {
			seal(withRealIp(msg, myIp), data => {
				if (ws?.readyState === WebSocket.OPEN) ws.send(data);
			});
		}
	};
}

// Browsers hide their local IP behind a random "<uuid>.local" mDNS name in ICE candidates.
// The other device has to resolve that name with multicast DNS, which many networks
// (campus, office, guest, some mesh routers) block, and then every candidate pair fails.
// The relay can't swap the name for the real IP any more (it only sees ciphertext), so it
// tells each page its own IP ("your-ip") and the page swaps its own candidates before sealing.
function withRealIp(msg: SignalMsg, ip: string | null): SignalMsg {
	if (!ip || msg.type !== "ice" || !msg.candidate.candidate) return msg;
	// "candidate:<foundation> <component> <proto> <priority> <address> <port> typ ..."
	const parts = msg.candidate.candidate.split(" ");
	if (!parts[4]?.endsWith(".local")) return msg;
	parts[4] = ip;
	return { type: "ice", candidate: { ...msg.candidate, candidate: parts.join(" ") } };
}

// ---------- public MQTT broker relay ----------

const BROKER_URL: string = import.meta.env.VITE_MQTT_URL || "wss://broker.emqx.io:8084/mqtt";
const TOPIC_PREFIX = "phone-controller-poc";

function connectBroker(role: Role, room: string, seal: Seal, open: Open, onMessage: OnMessage, onStatus: OnStatus): Signaling {
	const other: Role = role === "host" ? "controller" : "host";
	const inbox = `${TOPIC_PREFIX}/${room}/${role}`;
	const outbox = `${TOPIC_PREFIX}/${room}/${other}`;

	const client = mqtt.connect(BROKER_URL, { reconnectPeriod: 1000, connectTimeout: 10_000 });
	const publish = (msg: WireMsg) =>
		seal(msg, data => {
			if (client.connected) client.publish(outbox, data);
		});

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
		open(payload.toString(), msg => {
			if (msg.type === "host-online") publish({ type: "peer-joined" });
			else onMessage(msg);
		});
	});

	return { send: publish };
}
