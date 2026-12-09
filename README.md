# Phone controller PoC

Phone (browser) → Mac (browser) over a WebRTC DataChannel set up to behave like UDP
(`ordered: false, maxRetransmits: 0`). It sends two sliders plus the raw accelerometer and gyro readings.

No server takes part in the connection: the pages are static files, and the two devices pair by
QR code plus a short code the phone shows. It works the same from GitHub Pages or locally.

## Use

1. On the Mac, open the site (GitHub Pages, or `npm run dev` below).
2. If the page asks for **This Mac's Wi-Fi IP**, enter it (System Settings → Wi-Fi → Details).
   It's remembered, and saved in the page's address (`…/#ip=192.168.1.23`) so you can bookmark it.
3. Scan the QR code with the phone (same Wi-Fi).
4. The phone shows a code. Get it to the Mac in one of two ways:
   - **Copy** it on the phone and paste it into the Mac page. With the same Apple ID on both,
     Universal Clipboard carries it over; otherwise send it to yourself any way you like.
   - Tap **Show QR code** on the phone, then click **Scan the phone's QR code with the camera**
     on the Mac. The Mac asks for camera access only at that point.
5. Tap **Tap to start** on the phone and allow motion access.

If the phone reloads or the connection drops, the Mac makes a new QR code: scan it again.

## Run locally

```bash
npm install
npm run dev                         # https://localhost:5173
npm run build && npm run preview    # the static build, https://localhost:4173
```

Accept the self-signed certificate warning on the Mac and on the phone (motion sensors only
work over HTTPS). Locally the server tells the page the Mac's LAN IP, so step 2 is filled in.

## How pairing works without a server

A WebRTC connection needs each side to know the other's ICE credentials (a short username and
password), its DTLS certificate fingerprint, and an address to reach. Normally a signaling server
passes those along; here you do:

- **Mac → phone: the QR code.** Its URL fragment (`controller.html#u=…&p=…&f=…&c=…`) holds the Mac's
  credentials, fingerprint and IP:port. Browsers never send the fragment to any server, GitHub included.
- **Phone → Mac: the code.** About 75 characters: the phone's credentials and fingerprint. It needs no
  address: the phone starts the connection checks, and the Mac learns the phone's address from them.

Each side rebuilds a full SDP from those fields (`src/pairing.ts`).

**Why the Mac's IP:** browsers hide a page's local IP behind a random `<uuid>.local` name, and many
networks can't resolve those (they block multicast DNS). With no server around to tell the phone the
real address, the Mac page puts the IP you entered in the QR code instead.

**Why the phone needs to send a code back:** a web page can't listen for incoming connections, so the
phone can't just contact the Mac. And the Mac only accepts an encrypted connection from a certificate it
was told about in advance. The phone makes that certificate when the page opens, so nothing could
predict its fingerprint: it has to be carried back.

## Security

- **Input (phone → Mac)** goes over a WebRTC DataChannel, which is always encrypted (DTLS).
- **No man in the middle:** each side learns the other's certificate fingerprint from you (the phone
  reads the QR code, you carry the code back), and DTLS refuses any other certificate. That's why
  there is no verification code to type.
- **Nothing to steal in the codes:** the QR code and the phone's code hold no long-term secret. Someone
  who sees the QR code still can't connect, because the Mac only accepts a code you enter on it. Each QR
  code takes one phone code, and the pair is useless once the pages are closed.
- **No outside services:** no signaling server, no STUN or TURN. Only GitHub Pages serving the files.

## Deployed (GitHub Pages)

Every push to `main`/`master` builds and deploys the site (`.github/workflows/build.yml`).
In the repo settings, set **Pages → Source** to **GitHub Actions**.

## Files

| File | What it does |
| --- | --- |
| `src/pairing.ts` | Offer ⇄ QR fragment, answer ⇄ phone code, rebuilding the SDPs |
| `src/rtc.ts` | RTCPeerConnection setup (no ICE servers), ICE gathering, route detection |
| `src/protocol.ts` | 56-byte binary input packet, plus ping/pong for measuring RTT |
| `src/host.ts` | Mac page: QR code, IP field, code entry / camera scan, 3D phone, sliders, stats |
| `src/controller.ts` | Phone page: code (copy / QR), sensors, multi-touch sliders, sending |
| `src/latency.ts` | RTT samples (pinged at 20 Hz), avg / p90 / p99 / p99.9, live 30 s graph |
| `src/tilt.ts` | Gravity vector → rotation matrix (Rodrigues) → CSS `matrix3d` |

## Troubleshooting

- **"Not connected after 15 s":** check the IP (it changes when you switch networks) and that both
  devices are on the same Wi-Fi. Some networks (campus, office, guest) block devices from reaching each
  other (client isolation): try a home network or the phone's hotspot. Then click **New QR code**.
- **The Mac doesn't ask for the IP:** the browser showed the page its real address (some do, for
  example after the page has been given camera access), so none is needed.
- **The Mac's phone moves the wrong way:** tick "invert gravity sign".
- **No sensor data on iPhone:** the page must be HTTPS. Locally, if Safari won't allow motion access
  on a self-signed certificate, use `mkcert` (and trust its root CA on the phone).
- **Wrong IP in the QR code locally:** the address is chosen when the server starts. Restart
  `npm run dev` after switching networks.
