# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A proof of concept: a phone browser (`controller.html`) sends sliders + raw accelerometer/gyro to a computer's browser (`index.html`, the "host") over a WebRTC DataChannel configured to behave like UDP (`ordered: false, maxRetransmits: 0`). It works over Wi-Fi or over a USB cable (USB tethering / iPhone Personal Hotspot over USB, which is just another network link). No framework: plain TypeScript + DOM, bundled by Vite. No server or outside service takes part in connecting (no signaling server, no STUN/TURN): the user carries the handshake by QR code and a copied code. README.md has user-facing setup, security notes and troubleshooting.

## Commands

```bash
npm install
npm run dev        # Vite dev server on https://<LAN IP>:5173 (self-signed cert), prints the host page URL
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + vite build → dist/ (two entry points: host, controller)
```

There are no tests and no linter; `npm run typecheck` is the check. CI (`.github/workflows/build.yml`) runs `npm ci && npm run build` on Node 24 and deploys `dist/` to GitHub Pages on pushes to `main`/`master`.

Testing real behavior needs a phone on the same Wi-Fi: motion sensors only work in a secure context, hence HTTPS in dev. The LAN IPs injected into the host page (all IPv4 interfaces, `en0` first) are read on every request for the page, so reload it after switching networks or plugging in a phone. The handshake itself can be tested in headless Chrome with two tabs (host page, then the controller URL from `#url`), pasting the phone's `#answer` into the host's `#answer`. Background tabs don't run `requestAnimationFrame`, and the host only redraws from that loop, so bring the host tab to the front before reading its DOM.

## Architecture

Dev, `vite preview` and GitHub Pages all run the same code. The only difference: the local servers inject the host's LAN IPs into index.html as `window.__LAN_IPS__` (`lanIpPlugin` in `vite.config.ts`: `transformIndexHtml` in dev, a middleware in preview), and serve HTTPS with `@vitejs/plugin-basic-ssl`. Plugins are only enabled locally, and `base: "./"` keeps the build working under `/<repo>/`.

### Connection lifecycle (`src/pairing.ts`, `src/rtc.ts`)

1. **Host offer → QR**: the host creates the offer and the single `"input"` DataChannel, waits for ICE gathering to finish (no trickle: nothing could carry later candidates; no ICE servers, so it's instant), and reduces the SDP to ufrag, pwd, sha-256 fingerprint and IP:port candidates in the controller URL **fragment** (`#u=…&p=…&f=…&c=…`). Browsers put random `.local` mDNS names in place of local IPs and many networks can't resolve them, so `makeOffer` pairs every `.local` candidate's port with every host IP (Wi-Fi and/or USB; at most `MAX_CANDIDATES`). The IPs come from the host's `#ip=` fragment (comma-separated), `window.__LAN_IPS__`, or `localStorage`, else the user types them; the IP field only shows when the candidates have no real IPv4. Locally, the controller URL's hostname is the first field IP the server listens on.
2. **Phone answer → code**: the controller rebuilds an offer SDP (`offerSdp`, mid fixed at `"0"`), answers, and shows `<a|p>.<ufrag>.<pwd>.<fingerprint b64url>` (~75 chars) with Copy and an optional QR. It calls `setLocalDescription` immediately, so ICE checks to the host start before the user enters the code; the host's browser answers them and caches the DTLS ClientHello, and the connection opens as soon as the code is applied (tested in Chrome with a 4-minute gap).
3. **Code → host**: pasted into `#answer` or scanned with the webcam (`jsqr`, camera requested only on click). `answerSdp` rebuilds the answer with the host's own mid and **no candidates**: the host learns the phone's address from its checks, so the route shows `host ↔ prflx`. One offer takes one answer; on failure, phone disconnect or "New QR code", the host starts a fresh session (new offer, new QR).
4. **No verification code**: each side gets the other's DTLS fingerprint out of band (QR / code), so DTLS itself rules out a man in the middle. The phone sends input as soon as the channel opens.

### Wire protocol (`src/protocol.ts`)

Everything goes over the one unordered, no-retransmit channel, little-endian, with the type in byte 0:
- `MSG_INPUT`: 56 bytes. type u8, flags u8, 2 unused, seq u32, then 12 × f32 (sliderL, sliderR, accel xyz, accelG xyz, gyro z/x/y, interval).
- `MSG_PING` / `MSG_PONG`: 16 bytes, f64 sender time at offset 8. The controller echoes the ping back by flipping byte 0 to PONG.

The controller resets `seq` to 0 on channel open and increments before each send, so the host's `lastSeq` equals the number of packets sent. The host counts gaps (losses) and late packets (`seq <= lastSeq`, dropped). Sends are driven by every sensor reading plus slider changes (`pointerrawupdate` where available): Generic Sensor API (`Accelerometer`, `LinearAccelerationSensor`, `Gyroscope`, frequency requested high and clamped by the browser) where it delivers, else `devicemotion` (~60 Hz; the only source on iOS), which also fills any field the Generic Sensors don't cover. `FLAG_MOTION` marks packets sent after "Tap to start"; the host measures packet arrival intervals only between two such packets. Changing the packet layout means updating `encodeInput`/`decodeInput`, `INPUT_BYTES`, and the host's length check together.

### Pages

- `src/host.ts`: sessions, QR code + Copy link, IP field (comma-separated IPs), code entry and camera scan, 3D phone visualization (`src/tilt.ts`: gravity vector → Rodrigues rotation → CSS `matrix3d`), stats table, route display (`describeRoute`).
- `src/controller.ts`: the code (Copy / Show QR code), motion permission ("Tap to start", needed on iOS), multi-touch sliders, sending. The overlay keeps the code visible until the channel opens.
- `src/latency.ts`: `Samples` (avg/p90/p99/p99.9) and `SampleGraph` (30 s live graph), used for the 20 Hz ping RTT and for the input packet interval.

## Conventions

- Tabs for indentation, double quotes, ES2022 + strict TS. Imports between `src/` files have no extension.
- Comments explain *why* (network/browser quirks, security reasoning); keep that style when changing behavior.
- Keep README.md in sync when changing security, pairing, or setup behavior: it documents all three.
