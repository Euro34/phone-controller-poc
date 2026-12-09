/// <reference types="vite/client" />

interface Window {
	// The host's LAN IP, injected into index.html by `npm run dev` and `vite preview` (vite.config.ts).
	// Absent on GitHub Pages.
	__LAN_IP__?: string;
}
