# Phone controller PoC

Phone (browser) → computer (browser) over a WebRTC DataChannel set up to behave like UDP
(`ordered: false, maxRetransmits: 0`). It sends two sliders plus the raw accelerometer and gyro readings.

No server takes part in the connection: the pages are static files, and the two devices pair by
QR code plus a short code the phone shows. It works the same from GitHub Pages or locally, over Wi-Fi
or [over a USB cable](#over-usb).

## Use

1. On the computer, open the site (GitHub Pages, or `npm run dev` below).
2. If the page asks for **This device's IP**, enter it (on macOS: System Settings → Wi-Fi → Details).
   For USB, enter the USB address instead, or both separated by commas (see [Over USB](#over-usb)).
   It's remembered, and saved in the page's address (`…/#ip=192.168.1.23`) so you can bookmark it.
3. Scan the QR code with the phone (same Wi-Fi, or plugged in by USB), or click **Copy link** under it and
   open the link on the phone some other way.
4. The phone shows a code. Get it to the computer in one of two ways:
   - **Copy** it on the phone and paste it into the host page. With the same Apple ID on both,
     Universal Clipboard carries it over; otherwise send it to yourself any way you like.
   - Tap **Show QR code** on the phone, then click **Scan the phone's QR code with the camera**
     on the computer. It asks for camera access only at that point.
5. Tap **Tap to start** on the phone and allow motion access.

If the phone reloads or the connection drops, the host page makes a new QR code: scan it again.

## Run locally

```bash
npm install
npm run dev                         # https://localhost:5173
npm run build && npm run preview    # the static build, https://localhost:4173
```

Accept the self-signed certificate warning on the computer and on the phone (motion sensors only
work over HTTPS). Locally the server tells the page the computer's LAN IPs (all of them, USB included),
so step 2 is filled in. It reads them each time the host page loads, so after plugging the phone in,
reload the page.

## Over USB

A web page can't use the USB port directly, but the phone can share a network link over the cable,
and the connection goes over that link like it would over Wi-Fi (usually with steadier latency, since no radio is involved).

1. Turn on the link:
   - **iPhone:** Settings → Personal Hotspot → Allow Others to Join, then plug it in. On the Mac,
     "iPhone USB" appears in System Settings → Network. The Mac gets an address like `172.20.10.2`.
   - **Android:** plug it in, then Settings → Network → Hotspot & tethering → **USB tethering**. Windows
     and Linux support it out of the box; macOS needs a phone that uses NCM (many recent phones, often
     Android 11 and later) and doesn't support older RNDIS-only phones.
2. Find the computer's address on that link: on macOS, System Settings → Network → iPhone USB (or the
   phone's adapter) → Details. `npm run dev` lists it among the host page addresses when it starts, and
   fills it in on reload.
3. Put it in the host page's IP field. To keep Wi-Fi as a fallback, list both: `172.20.10.2, 192.168.1.23`.
   The QR code then offers both addresses, and the connection uses whichever the phone reaches.
4. Scan the QR code as usual. The phone can have Wi-Fi off: on GitHub Pages it loads the page over mobile
   data. Locally it loads it from the first address in the field that the dev server listens on, so
   put the USB address first (or open the host page at its USB address: that one goes first by default).

The phone's status line shows which address it connected to (`webrtc connected · host ↔ host 172.20.10.2`),
so you can tell USB from Wi-Fi.

## Send rate

The phone sends a packet for every new sensor reading and every slider move, with nothing in
between: the sensors are the clock. Browsers cap motion sensors at about 60 Hz (a privacy measure), so
that is the usual rate. On Chrome for Android the page uses the Generic Sensor API, asking for the
highest frequency the browser allows, and sends accelerometer and gyroscope readings as each arrives;
elsewhere (iOS) it uses `devicemotion`. Slider moves use `pointerrawupdate` where available, so they go
out at the touchscreen's rate instead of the display's. The host shows the time between packets
arriving (top right and the second graph); the phone shows its own packets/s and sensor source.

## How pairing works without a server

A WebRTC connection needs each side to know the other's ICE credentials (a short username and
password), its DTLS certificate fingerprint, and an address to reach. Normally a signaling server
passes those along; here you do:

- **Host → phone: the QR code.** Its URL fragment (`controller.html#u=…&p=…&f=…&c=…`) holds the host's
  credentials, fingerprint and IP:port. Browsers never send the fragment to any server, GitHub included.
- **Phone → host: the code.** About 75 characters: the phone's credentials and fingerprint. It needs no
  address: the phone starts the connection checks, and the host learns the phone's address from them.

Each side rebuilds a full SDP from those fields (`src/pairing.ts`).

**Why the host's IP:** browsers hide a page's local IP behind a random `<uuid>.local` name, and many
networks can't resolve those (they block multicast DNS). With no server around to tell the phone the
real address, the host page puts the IP you entered in the QR code instead.

**Why the phone needs to send a code back:** a web page can't listen for incoming connections, so the
phone can't just contact the host. And the host only accepts an encrypted connection from a certificate it
was told about in advance. The phone makes that certificate when the page opens, so nothing could
predict its fingerprint: it has to be carried back.

## Security

- **Input (phone → host)** goes over a WebRTC DataChannel, which is always encrypted (DTLS).
- **No man in the middle:** each side learns the other's certificate fingerprint from you (the phone
  reads the QR code, you carry the code back), and DTLS refuses any other certificate. That's why
  there is no verification code to type.
- **Nothing to steal in the codes:** the QR code and the phone's code hold no long-term secret. Someone
  who sees the QR code still can't connect, because the host only accepts a code you enter on it. Each QR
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
| `src/host.ts` | Host page: QR code + link, IP field (Wi-Fi and/or USB), code entry / camera scan, 3D phone, sliders, stats |
| `src/controller.ts` | Phone page: code (copy / QR), sensors at the highest rate allowed, multi-touch sliders, sending |
| `src/latency.ts` | Timed samples (RTT pinged at 20 Hz, packet interval), avg / p90 / p99 / p99.9, live 30 s graphs |
| `src/tilt.ts` | Gravity vector → rotation matrix (Rodrigues) → CSS `matrix3d` |

## Troubleshooting

- **"Not connected after 15 s":** check the IP (it changes when you switch networks) and that both
  devices are on the same Wi-Fi, or that USB tethering is on and the USB address is in the IP field. Some networks (campus, office, guest) block devices from reaching each
  other (client isolation): try a home network or the phone's hotspot. Then click **New QR code**.
- **The host page doesn't ask for the IP:** the browser showed the page its real address (some do, for
  example after the page has been given camera access), so none is needed.
- **The on-screen phone moves the wrong way:** tick "invert gravity sign".
- **No sensor data on iPhone:** the page must be HTTPS. Locally, if Safari won't allow motion access
  on a self-signed certificate, use `mkcert` (and trust its root CA on the phone).
- **Wrong IP in the QR code locally:** the addresses are read each time the host page loads. Reload it
  after switching networks or plugging the phone in.
- **RTT spikes up to ~100 ms in a repeating sawtooth:** usually AWDL, Apple's peer-to-peer Wi-Fi
  (AirDrop, AirPlay, Sidecar, Universal Control, Handoff). While it's on, the computer's radio regularly
  leaves your router's channel, and packets wait until it returns. Check with `ifconfig awdl0`
  (`status: active`). `sudo ifconfig awdl0 down` turns it off until something needs it again
  (`up` turns it back on). To keep it off longer, turn off AirDrop ("No One"), Handoff, AirPlay
  Receiver and Universal Control / Sidecar. For a test run, keep it down in a spare Terminal tab
  (Ctrl-C to stop):
  ```bash
  sudo -v && while true; do sudo ifconfig awdl0 down; sleep 1; done
  ```
  While AWDL is down, AirDrop, AirPlay to this computer, Sidecar, Universal Control, iPhone Mirroring and
  Apple Watch unlock don't work.
