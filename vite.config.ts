import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { signalingPlugin } from "./server/signaling-plugin.ts";

const PORT = 5173;

// The phone can't open "localhost" (that would be the phone itself), so the QR code
// points at the Mac's address on the local network. Prefer en0 (Wi-Fi on a Mac).
function lanAddress(): string {
	const all = networkInterfaces();
	const order = ["en0", ...Object.keys(all).filter(n => n !== "en0")];
	for (const name of order) {
		for (const a of all[name] ?? []) {
			if (a.family === "IPv4" && !a.internal) return a.address;
		}
	}
	return "localhost";
}

export default defineConfig(({ command, isPreview }) => {
	const dev = command === "serve" && !isPreview;
	const LAN_IP = dev ? lanAddress() : "localhost";
	const controllerUrl = `https://${LAN_IP}:${PORT}/controller.html`;
	if (dev) console.log(`\n  Phone controller URL: ${controllerUrl}\n`);

	return {
		// Relative paths, so the build works under any subpath (GitHub Pages serves /<repo>/)
		base: "./",
		// Dev only. basicSsl: phone motion sensors only work on HTTPS (a "secure context").
		// signalingPlugin: the handshake relay. The static build uses a public MQTT broker instead
		// (see src/signaling.ts), and GitHub Pages already provides HTTPS.
		plugins: dev ? [basicSsl(), signalingPlugin(LAN_IP)] : [],
		server: { host: true, port: PORT, strictPort: true },
		define: { __CONTROLLER_URL__: JSON.stringify(controllerUrl) },
		build: {
			rollupOptions: {
				input: {
					host: fileURLToPath(new URL("./index.html", import.meta.url)),
					controller: fileURLToPath(new URL("./controller.html", import.meta.url))
				}
			}
		}
	};
});
