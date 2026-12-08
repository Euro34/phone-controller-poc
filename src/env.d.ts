/// <reference types="vite/client" />

// Injected by vite.config.ts
declare const __CONTROLLER_URL__: string;

interface ImportMetaEnv {
	// Optional: a different MQTT-over-WebSocket broker for the static build's signaling
	readonly VITE_MQTT_URL?: string;
}
