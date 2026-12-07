# Phone controller PoC

Phone (browser) → Mac (browser) over a WebRTC DataChannel set up to behave like UDP
(`ordered: false, maxRetransmits: 0`). It sends two sliders plus the raw accelerometer and gyro readings.

## Run

```bash
npm install
npm run dev
```

1. On the Mac, open https://localhost:5173 and accept the self-signed certificate warning.
2. On the phone (same Wi-Fi), scan the QR code and accept the certificate warning.
3. Tap **Tap to start** and allow motion access.

## Files

| File | What it does |
| --- | --- |
| `server/signaling-plugin.ts` | WebSocket relay inside the Vite dev server. Used only for the handshake. |
| `src/protocol.ts` | 56-byte binary input packet, plus ping/pong for measuring RTT |
| `src/rtc.ts` | RTCPeerConnection setup and route detection (`host ↔ host` = direct LAN) |
| `src/host.ts` | Mac page: 3D phone, sliders, stats table |
| `src/controller.ts` | Phone page: sensors, multi-touch sliders, sending |
| `src/latency.ts` | RTT samples (pinged at 20 Hz), avg / p90 / p99 / p99.9, live 30 s graph |
| `src/tilt.ts` | Gravity vector → rotation matrix (Rodrigues) → CSS `matrix3d` |

## Troubleshooting

- **"webrtc failed" while signaling is online:** browsers hide local IPs behind random `.local`
  mDNS names, and many networks block the multicast needed to resolve them. The signaling relay
  replaces those names with each device's real IP, so this should now connect. If it still fails,
  the network is blocking UDP between devices (client isolation): try a home network or your phone's hotspot.
- **The Mac's phone moves the wrong way:** tick "invert gravity sign".
- **No sensor data on iPhone:** the page must be HTTPS. If Safari won't allow motion access on
  a self-signed certificate, use `mkcert` (and trust its root CA on the phone) or a tunnel such as
  `cloudflared tunnel --url https://localhost:5173`.
- **Wrong IP in the QR code:** the address is chosen when the server starts. Restart `npm run dev` after switching networks.
