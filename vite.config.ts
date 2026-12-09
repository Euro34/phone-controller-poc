import { defineConfig, type Plugin } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const PORT = 5173;

// The phone can't open "localhost" (that would be the phone itself), so the QR code
// points at this computer's addresses on the local network: every IPv4 interface, en0 (usually
// Wi-Fi) first. A phone plugged in by USB (USB tethering, or iPhone Personal Hotspot over USB)
// adds an interface of its own, so read them on every request: reloading the host page after
// plugging the phone in picks it up, with no server restart. Self-assigned 169.254.x.x addresses
// mean the interface got no network, so they would only make the QR code bigger.
function lanAddresses(): string[] {
	const all = networkInterfaces();
	const order = ["en0", ...Object.keys(all).filter(n => n !== "en0")];
	const ips: string[] = [];
	for (const name of order) {
		for (const a of all[name] ?? []) {
			if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) ips.push(a.address);
		}
	}
	return ips;
}

const lanIpScript = () => `<script>window.__LAN_IPS__ = ${JSON.stringify(lanAddresses())};</script>`;
const printHostUrls = (port: number) => {
	const ips = lanAddresses();
	console.log(`\n  Host page: ${(ips.length ? ips : ["localhost"]).map(ip => `https://${ip}:${port}/`).join("  ")}\n`);
};

// The host page needs this computer's LAN IPs twice: for the phone's QR URL (the browser may have opened the
// page as localhost, which the phone can't reach), and as the addresses in the QR code's offer
// (browsers hide local IPs from pages, see src/pairing.ts). On GitHub Pages the user types them in;
// locally the server knows them, so it injects them as window.__LAN_IPS__.
// - dev: transformIndexHtml (runs on every request for the page).
// - preview: it serves the built files as they are, so a middleware rewrites index.html.
function lanIpPlugin(): Plugin {
	return {
		name: "lan-ip",
		transformIndexHtml(html, ctx) {
			if (ctx.path !== "/index.html") return html;
			return html.replace("</head>", `${lanIpScript()}</head>`);
		},
		configurePreviewServer(server) {
			const indexHtml = resolve(server.config.root, server.config.build.outDir, "index.html");
			printHostUrls(server.config.preview.port ?? 4173);
			server.middlewares.use((req, res, next) => {
				const path = (req.url ?? "/").split(/[?#]/)[0];
				if (path !== "/" && path !== "/index.html") return next();
				const html = readFileSync(indexHtml, "utf8").replace("</head>", `${lanIpScript()}</head>`);
				res.setHeader("Content-Type", "text/html");
				res.setHeader("Cache-Control", "no-cache");
				res.end(html);
			});
		}
	};
}

export default defineConfig(({ command, isPreview }) => {
	const local = command === "serve"; // npm run dev, or vite preview
	if (local && !isPreview) printHostUrls(PORT);

	return {
		// Relative paths, so the build works under any subpath (GitHub Pages serves /<repo>/)
		base: "./",
		// Local only. basicSsl: phone motion sensors (and crypto, clipboard) need HTTPS, a
		// "secure context"; GitHub Pages already provides it. lanIpPlugin: see above.
		plugins: local ? [basicSsl(), lanIpPlugin()] : [],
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
