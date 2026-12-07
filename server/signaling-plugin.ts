import type { Plugin } from "vite";
import { WebSocketServer, WebSocket } from "ws";

type Role = "host" | "controller";

// Browsers hide their local IP behind a random "<uuid>.local" mDNS name in ICE candidates.
// The other device has to resolve that name with multicast DNS, which many networks
// (campus, office, guest, some mesh routers) block. When that happens, every candidate pair
// fails and WebRTC ends in "failed", even though the devices can reach each other
// (the signaling WebSocket works fine). The relay already knows each device's real IP
// from its socket, so it swaps the .local name for that IP.
function realIp(remote: string | undefined, lanIp: string): string | null {
	if (!remote) return null;
	const ip = remote.replace(/^::ffff:/, "");
	// The Mac usually opens the host page on localhost: use its LAN address instead
	if (ip === "127.0.0.1" || ip === "::1") return lanIp === "localhost" ? null : lanIp;
	return ip;
}

function rewriteMdns(raw: string, ip: string | null): string {
	if (!ip) return raw;
	let msg: any;
	try {
		msg = JSON.parse(raw);
	} catch {
		return raw;
	}
	const cand: unknown = msg?.candidate?.candidate;
	if (msg?.type !== "ice" || typeof cand !== "string") return raw;
	// "candidate:<foundation> <component> <proto> <priority> <address> <port> typ ..."
	const parts = cand.split(" ");
	if (!parts[4]?.endsWith(".local")) return raw;
	parts[4] = ip;
	msg.candidate.candidate = parts.join(" ");
	return JSON.stringify(msg);
}

// Minimal signaling relay for ONE host + ONE controller.
// It only forwards the WebRTC handshake (offer / answer / ICE candidates).
// After the DataChannel opens, controller input never passes through here.
export function signalingPlugin(lanIp: string): Plugin {
	return {
		name: "poc-signaling",
		configureServer(server) {
			const wss = new WebSocketServer({ noServer: true });
			const peers: Partial<Record<Role, WebSocket>> = {};

			server.httpServer?.on("upgrade", (req, socket, head) => {
				const url = new URL(req.url ?? "/", "http://localhost");
				if (url.pathname !== "/signal") return; // not ours: leave it for Vite's HMR socket
				const role = url.searchParams.get("role");
				if (role !== "host" && role !== "controller") {
					socket.destroy();
					return;
				}
				const ip = realIp(req.socket.remoteAddress, lanIp);
				wss.handleUpgrade(req, socket, head, ws => onConnect(ws, role, ip));
			});

			function onConnect(ws: WebSocket, role: Role, ip: string | null) {
				peers[role]?.close(); // newest tab with this role wins
				peers[role] = ws;
				const other: Role = role === "host" ? "controller" : "host";

				// Whenever both sides are present, the host starts a fresh call.
				if (peers.host && peers.controller) {
					peers.host.send(JSON.stringify({ type: "peer-joined" }));
				}

				ws.on("message", data => {
					const target = peers[other];
					if (target?.readyState === WebSocket.OPEN) target.send(rewriteMdns(data.toString(), ip));
				});
				ws.on("close", () => {
					if (peers[role] === ws) delete peers[role];
				});
			}
		}
	};
}
