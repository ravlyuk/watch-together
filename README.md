# watch-together

Synchronize play/pause/seek of a video that each person loads and streams
**natively in their own browser** — no screen sharing, no video proxying.
Works on any site that renders an HTML5 `<video>` element (including inside
iframes), because the sync layer never touches the video stream itself,
only tiny control events.

```
┌─────────────┐        WebSocket (play/pause/seek/ping)        ┌─────────────┐
│  Browser A   │ <───────────────────────────────────────────> │  Sync server │
│ (extension)  │                                                │  (FastAPI)  │
└─────────────┘                                                └──────┬──────┘
                                                                        │
┌─────────────┐                                                        │
│  Browser B   │ <──────────────────────────────────────────────────────┘
│ (extension)  │
└─────────────┘
```

Each browser independently opens the target page and plays the video
itself; the server only relays "I just pressed play at 12.3s" style
messages between the room's members.

## Parts

- [`backend/`](backend/README.md) — FastAPI + WebSocket signaling server,
  plus the local-file cinema UI at `/`.
- [`extension/`](extension) — Manifest V3 browser extension: a content
  script that finds the page's `<video>` element and keeps it in sync,
  plus a popup to set the server URL / room code.

## Quick start

1. Run the sync server (see `backend/README.md`) — locally for testing,
   or on a small public VM/host so a remote friend can reach it over
   `wss://`.
2. Load the extension unpacked:
   - Chrome/Edge: `chrome://extensions` → enable Developer Mode → "Load
     unpacked" → select the `extension/` folder.
3. On the page with the video, open the extension popup, set the server
   URL and a room code (use "New" to mint one), click **Connect**.
4. Send the same room code to your friend; they open the same page and
   click **Connect** too. Pressing play/pause on either side now syncs
   the other.
5. Run your voice call separately (Discord, WhatsApp, a plain WebRTC
   call, etc.) — this project intentionally does not bundle a call, so
   it stays simple and works alongside whatever call tool you already use.

## Known limitations

- **Cross-origin iframes without a `<video>` in an accessible frame**:
  some players deliberately block extension content scripts or use
  canvas/WebGL rendering instead of a real `<video>` element (rare, but
  it happens); those sites can't be synced this way.
- **No content downloading/rebroadcasting by design.** Each side must be
  able to load the page on its own; the tool cannot make content
  reachable to someone who otherwise couldn't access it, since doing so
  would mean redistributing the video stream rather than syncing two
  independent playbacks — a very different (and legally risky) feature
  that this project deliberately does not implement.
- **Latency compensation is approximate** (based on ping/pong RTT); on a
  Vietnam↔Kyiv link, expect sync to be accurate to within a few hundred
  milliseconds, which is generally imperceptible for casual co-watching.
