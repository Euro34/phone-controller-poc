import { defineConfig, type Plugin } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const PORT = 5173;

// The phone can't open "localhost" (that would be the phone itself), so the QR code
// points at this computer's address on the local network. Prefer en0 (usually Wi-Fi).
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

// The host page needs this computer's LAN IP twice: for the phone's QR URL (the browser may have opened the
// page as localhost, which the phone can't reach), and as the address in the QR code's offer
// (browsers hide local IPs from pages, see src/pairing.ts). On GitHub Pages the user types it in;
// locally the server knows it, so it injects it as window.__LAN_IP__.
// - dev: transformIndexHtml.
// - preview: it serves the built files as they are, so a middleware rewrites index.html.
function lanIpPlugin(lanIp: string): Plugin {
	const script = `<script>window.__LAN_IP__ = ${JSON.stringify(lanIp)};</script>`;
	return {
		name: "lan-ip",
		transformIndexHtml(html, ctx) {
			if (lanIp === "localhost" || ctx.path !== "/index.html") return html;
			return html.replace("</head>", `${script}</head>`);
		},
		configurePreviewServer(server) {
			const indexHtml = resolve(server.config.root, server.config.build.outDir, "index.html");
			console.log(`\n  Host page: https://${lanIp}:${server.config.preview.port}/\n`);
			server.middlewares.use((req, res, next) => {
				const path = (req.url ?? "/").split(/[?#]/)[0];
				if (lanIp === "localhost" || (path !== "/" && path !== "/index.html")) return next();
				const html = readFileSync(indexHtml, "utf8").replace("</head>", `${script}</head>`);
				res.setHeader("Content-Type", "text/html");
				res.setHeader("Cache-Control", "no-cache");
				res.end(html);
			});
		}
	};
}

export default defineConfig(({ command, isPreview }) => {
	const local = command === "serve"; // npm run dev, or vite preview
	const lanIp = local ? lanAddress() : "localhost";
	if (local && !isPreview) console.log(`\n  Host page: https://${lanIp}:${PORT}/\n`);

	return {
		// Relative paths, so the build works under any subpath (GitHub Pages serves /<repo>/)
		base: "./",
		// Local only. basicSsl: phone motion sensors (and crypto, clipboard) need HTTPS, a
		// "secure context"; GitHub Pages already provides it. lanIpPlugin: see above.
		plugins: local ? [basicSsl(), lanIpPlugin(lanIp)] : [],
		server: { host: true, port: PORT, strictPort: true },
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
