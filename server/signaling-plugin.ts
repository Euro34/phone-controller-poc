import type { Plugin } from "vite";
import { WebSocketServer, WebSocket } from "ws";

type Role = "host" | "controller";

// Browsers hide their local IP behind a random "<uuid>.local" mDNS name in ICE candidates,
// and many networks (campus, office, guest, some mesh routers) block the multicast DNS needed
// to resolve it. The relay knows each device's real IP from its socket, but the messages are
// encrypted end to end (src/pairing.ts), so it can't rewrite them. Instead it tells each page
// its own IP ("your-ip") and the page swaps the .local name itself before encrypting.
function realIp(remote: string | undefined, lanIp: string): string | null {
	if (!remote) return null;
	const ip = remote.replace(/^::ffff:/, "");
	// The Mac usually opens the host page on localhost: use its LAN address instead
	if (ip === "127.0.0.1" || ip === "::1") return lanIp === "localhost" ? null : lanIp;
	return ip;
}

// Minimal signaling relay for ONE host + ONE controller.
// It only forwards the WebRTC handshake (offer / answer / ICE candidates), encrypted by the
// pages with the key from the QR code: to the relay they are opaque strings.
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
				if (ip) ws.send(JSON.stringify({ type: "your-ip", ip }));

				// Whenever both sides are present, the host starts a fresh call.
				if (peers.host && peers.controller) {
					peers.host.send(JSON.stringify({ type: "peer-joined" }));
				}

				ws.on("message", data => {
					const target = peers[other];
					if (target?.readyState === WebSocket.OPEN) target.send(data.toString());
				});
				ws.on("close", () => {
					if (peers[role] === ws) delete peers[role];
				});
			}
		}
	};
}
