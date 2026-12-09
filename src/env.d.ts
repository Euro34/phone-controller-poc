/// <reference types="vite/client" />

interface Window {
	// This device's LAN IPv4 addresses (Wi-Fi, and USB when a phone is tethered), injected into
	// index.html by `npm run dev` and `vite preview` (vite.config.ts). Absent on GitHub Pages.
	__LAN_IPS__?: string[];
}
