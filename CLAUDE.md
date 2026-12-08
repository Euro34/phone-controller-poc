# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A proof of concept: a phone browser (`controller.html`) sends sliders + raw accelerometer/gyro to a Mac browser (`index.html`, the "host") over a WebRTC DataChannel configured to behave like UDP (`ordered: false, maxRetransmits: 0`). No framework: plain TypeScript + DOM, bundled by Vite. README.md has user-facing setup, security notes and troubleshooting.

## Commands

```bash
npm install
npm run dev        # Vite dev server on https://<LAN IP>:5173 (self-signed cert), prints the phone URL
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + vite build → dist/ (two entry points: host, controller)
```

There are no tests and no linter; `npm run typecheck` is the check. CI (`.github/workflows/build.yml`) runs `npm ci && npm run build` on Node 24 and deploys `dist/` to GitHub Pages on pushes to `main`/`master`.

Testing real behavior needs a phone on the same Wi-Fi: motion sensors only work in a secure context, hence HTTPS in dev. The LAN IP baked into the QR URL is picked when the dev server starts (prefers `en0`), so restart it after switching networks.

## Architecture

Two pages, two runtime modes. The mode split is the main thing to keep in mind:

| | `npm run dev` | Static build (GitHub Pages) |
| --- | --- | --- |
| Signaling transport | WebSocket relay in the Vite dev server (`server/signaling-plugin.ts`, path `/signal`) | Public MQTT broker (`wss://broker.emqx.io:8084/mqtt`, override with `VITE_MQTT_URL`), topics `phone-controller-poc/<room>/<role>` |
| Selected by | `import.meta.env.DEV` in `src/signaling.ts` | same |
| HTTPS | `@vitejs/plugin-basic-ssl` | Pages provides it |
| Controller URL | `__CONTROLLER_URL__` (defined in `vite.config.ts`, LAN IP) | `controller.html` relative to the host page |

Vite plugins are only enabled in dev (`vite.config.ts`), and `base: "./"` keeps the build working under `/<repo>/`.

### Connection lifecycle

1. **Pairing** (`src/pairing.ts`): the host creates a random `room` (24 hex chars) and a 16-byte key, stored in `sessionStorage` for the tab's lifetime, and puts them in the QR URL **fragment** (`#room=…&key=…`) so no server ever sees them. The controller reads its pairing from `location.hash`.
2. **Signaling** (`src/signaling.ts`): every handshake message (`offer`/`answer`/`ice`/`peer-joined`) is AES-GCM sealed with the pairing key, with timestamp + IV replay protection. Relay and broker only see ciphertext. Seal/open are async, so they run through promise chains to preserve ordering (ICE must not overtake its offer). Relay-originated messages (`peer-joined`, `your-ip`) are plain JSON and are told apart by a leading `{`.
   - The host starts a fresh call on every `peer-joined`. On MQTT, presence is emulated: the host publishes `host-online`, and the controller answers with `peer-joined`.
   - mDNS workaround (dev only): the relay tells each page its real IP (`your-ip`), and the page rewrites its own `.local` ICE candidates **before** sealing, since the relay can't read them. In MQTT mode the host does the same with `location.hostname` when that is an IPv4 literal (`vite preview` redirects loopback to the LAN IP for this and for the QR URL); on GitHub Pages it can't, so it relies on mDNS.
3. **WebRTC** (`src/rtc.ts`): the host creates the offer and the single `"input"` DataChannel; the controller answers. Remote ICE candidates are queued until the remote description is set. STUN is a fallback only; there is no TURN.
4. **Verification**: on channel open, both sides hash the two DTLS fingerprints + key into a 6-digit code (`verificationCode`). The phone displays it and the user types it on the host. 3 wrong attempts: the host resets its pairing and needs a new QR code. **The phone sends no input until it receives the first ping**, which is how the host signals "code accepted".

### Wire protocol (`src/protocol.ts`)

Everything goes over the one unordered, no-retransmit channel, little-endian, with the type in byte 0:
- `MSG_INPUT`: 56 bytes. type u8, flags u8, 2 unused, seq u32, then 12 × f32 (sliderL, sliderR, accel xyz, accelG xyz, gyro z/x/y, interval).
- `MSG_PING` / `MSG_PONG`: 16 bytes, f64 sender time at offset 8. The controller echoes the ping back by flipping byte 0 to PONG.

The controller resets `seq` to 0 on channel open and increments before each send, so the host's `lastSeq` equals the number of packets sent. The host counts gaps (losses) and late packets (`seq <= lastSeq`, dropped). Sends are driven by the `devicemotion` event (~60 Hz) plus slider changes. Changing the packet layout means updating `encodeInput`/`decodeInput`, `INPUT_BYTES`, and the host's length check together.

### Pages

- `src/host.ts`: QR code, code entry, 3D phone visualization (`src/tilt.ts`: gravity vector → Rodrigues rotation → CSS `matrix3d`), stats table, route display (`describeRoute`, where `host ↔ host` means direct LAN).
- `src/controller.ts`: motion permission ("Tap to start", needed on iOS), multi-touch sliders, sending.
- `src/latency.ts`: 20 Hz ping RTT stats (avg/p90/p99/p99.9) and a 30 s live graph.

## Conventions

- Tabs for indentation, double quotes, ES2022 + strict TS. Imports between `src/` files have no extension; `vite.config.ts` imports `server/*.ts` with the extension (`allowImportingTsExtensions`).
- Comments explain *why* (network/browser quirks, security reasoning); keep that style when changing behavior.
- Keep README.md in sync when changing security, signaling, or setup behavior: it documents all three.
