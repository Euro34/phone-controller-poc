import type { Plugin } from "vite";
import { WebSocketServer, WebSocket } from "ws";

type Role = "host" | "controller";

// Minimal signaling relay for ONE host + ONE controller.
// It only forwards the WebRTC handshake (offer / answer / ICE candidates).
// After the DataChannel opens, controller input never passes through here.
export function signalingPlugin(): Plugin {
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
				wss.handleUpgrade(req, socket, head, ws => onConnect(ws, role));
			});

			function onConnect(ws: WebSocket, role: Role) {
				peers[role]?.close(); // newest tab with this role wins
				peers[role] = ws;
				const other: Role = role === "host" ? "controller" : "host";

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
