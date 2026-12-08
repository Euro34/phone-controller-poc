# Phone controller PoC

Phone (browser) → Mac (browser) over a WebRTC DataChannel set up to behave like UDP
(`ordered: false, maxRetransmits: 0`). It sends two sliders plus the raw accelerometer and gyro readings.

## Run

```bash
npm install
npm run dev
```

```bash
npm run build
npx vite preview
```

1. On the Mac, open https://localhost:5173 and accept the self-signed certificate warning.
2. On the phone (same Wi-Fi), scan the QR code and accept the certificate warning.
3. Tap **Tap to start** and allow motion access.
4. The phone shows a 6-digit code. Type it into the Mac page. Input is accepted only after that.

To try the static build locally (MQTT signaling, as on GitHub Pages), run `npm run build && npm run preview`
and open https://localhost:4173. It redirects to the Mac's LAN IP, so the QR code points somewhere
the phone can reach.

## Security

- **Input (phone → Mac)** goes over a WebRTC DataChannel, which is always encrypted (DTLS).
- **Handshake**: the QR code carries a random room code and a 128-bit key in the URL fragment
  (`controller.html#room=…&key=…`), which browsers never send to a server. Every handshake message
  is encrypted and authenticated with that key (AES-GCM), so the dev relay or the public broker only
  sees ciphertext, and nobody without the QR code can inject messages. Old messages are rejected,
  so a recorded one can't be replayed.
- **6-digit code**: both pages hash the two DTLS certificate fingerprints they actually see (plus the
  key) into a code. The phone shows it, you type it on the Mac. If someone were in the middle, the codes
  wouldn't match. The phone sends no input until the Mac accepts the code. After 3 wrong codes the Mac
  closes the call and asks for a new QR code.
- Each host tab gets its own key (kept for the tab's lifetime, so a reload keeps the QR code valid).

## Deployed (GitHub Pages)

Every push to `main`/`master` builds and deploys the site (`.github/workflows/build.yml`).
In the repo settings, set **Pages → Source** to **GitHub Actions**.

GitHub Pages only serves static files, so the dev server's relay isn't there. The static build
sends the handshake through a public MQTT broker instead (`wss://broker.emqx.io:8084/mqtt`;
set `VITE_MQTT_URL` at build time to use another one). The host page makes a random room code,
puts it in the QR URL, and both pages use it as their topic name. The broker only sees encrypted
handshake messages (see Security). Input still travels directly between the devices.

## Files

| File | What it does |
| --- | --- |
| `server/signaling-plugin.ts` | WebSocket relay inside the Vite dev server. Used only for the handshake. |
| `src/signaling.ts` | Handshake client: the dev relay under `npm run dev`, a public MQTT broker in the static build |
| `src/pairing.ts` | Pairing key from the QR code, handshake encryption, 6-digit verification code |
| `src/protocol.ts` | 56-byte binary input packet, plus ping/pong for measuring RTT |
| `src/rtc.ts` | RTCPeerConnection setup and route detection (`host ↔ host` = direct LAN) |
| `src/host.ts` | Mac page: 3D phone, sliders, stats table |
| `src/controller.ts` | Phone page: sensors, multi-touch sliders, sending |
| `src/latency.ts` | RTT samples (pinged at 20 Hz), avg / p90 / p99 / p99.9, live 30 s graph |
| `src/tilt.ts` | Gravity vector → rotation matrix (Rodrigues) → CSS `matrix3d` |

## Troubleshooting

- **"webrtc failed" while signaling is online:** browsers hide local IPs behind random `.local`
  mDNS names, and many networks block the multicast needed to resolve them. The dev relay tells
  each page its own real IP and the page swaps it in before encrypting the candidate, so this should now connect. If it still fails,
  the network is blocking UDP between devices (client isolation): try a home network or your phone's hotspot.
- **"webrtc connecting" forever on the deployed site:** the deployed site has no relay of its own
  to replace those `.local` names, so it only connects on networks where mDNS works (most home Wi-Fi)
  or where the public STUN address works. On restrictive networks, use `npm run dev` or
  `npm run preview` (there the host page is served from the Mac's LAN IP, which it swaps into its own
  candidates), or add a TURN server to `RTC_CONFIG` in `src/rtc.ts`.
- **The Mac's phone moves the wrong way:** tick "invert gravity sign".
- **No sensor data on iPhone:** the page must be HTTPS. If Safari won't allow motion access on
  a self-signed certificate, use `mkcert` (and trust its root CA on the phone) or a tunnel such as
  `cloudflared tunnel --url https://localhost:5173`.
- **Wrong IP in the QR code:** the address is chosen when the server starts. Restart `npm run dev` after switching networks.
