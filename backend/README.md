# watch-together sync server

A minimal FastAPI + WebSocket server that keeps two (or more) *independently
playing* HTML5 `<video>` elements in sync. It never touches the actual video
stream — only tiny JSON control messages (`play` / `pause` / `seek` / `ping`).

## Run locally

```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

The server exposes:

- `GET /` — local-file cinema UI. Each person picks a movie already on
  their own laptop; the file is never uploaded.
- `GET /health` — liveness check.
- `GET /rooms/new` — mint a random room id, e.g. `{"room_id": "a1b2c3d4"}`.
- `WS /ws/{room_id}` — join a room; see protocol below.

## Protocol

Client → server messages (discriminated by `type`):

```json
{"type": "event", "action": "play", "current_time_seconds": 12.34, "playback_rate": 1.0}
{"type": "event", "action": "pause", "current_time_seconds": 12.34, "playback_rate": 1.0}
{"type": "event", "action": "seek", "current_time_seconds": 45.0, "playback_rate": 1.0}
{"type": "ping", "client_sent_at_ms": 1712345678901}
{"type": "file", "fingerprint": {"name": "movie.mp4", "size_bytes": 123, "mime_type": "video/mp4", "sha256": "<64 hex chars>", "duration_seconds": 120.0, "video_width": 1920, "video_height": 1080, "last_modified_ms": 0, "video_codec": "H.264", "audio_codec": "AAC", "bitrate_bps": 4500000}}
```

Server → client messages:

```json
{"type": "room_state", "room_id": "a1b2c3d4", "client_id": "e3f1...", "member_count": 1}
{"type": "member_joined", "client_id": "...", "member_count": 2}
{"type": "member_left", "client_id": "...", "member_count": 1}
{"type": "sync", "action": "play", "current_time_seconds": 12.34, "playback_rate": 1.0, "origin_client_id": "...", "server_sent_at_ms": 1712345678950}
{"type": "pong", "client_sent_at_ms": 1712345678901, "server_sent_at_ms": 1712345678950}
{"type": "file_state", "files": {"<client_id>": {"name": "movie.mp4", "...": "..."}}, "match": {"is_match": true, "is_waiting_for_peer": false, "mismatched_fields": []}}
```

Clients should use `ping`/`pong` round trips to estimate latency and adjust
the `current_time_seconds` they receive in `sync` messages so playback stays
aligned despite network delay.

## Important: keep this at a single machine

Room state lives in this process's memory (`app/room_manager.py`), not in a
shared datastore. If you run more than one machine/instance behind the same
load balancer, two clients in the same room can land on different machines
and never see each other's events — the member count and sync will both
misbehave. Fly.io's `fly launch` creates 2 machines by default for HA; run
`fly scale count 1` after deploying (already reflected in `fly.toml`).
Scaling to multiple machines would require moving room state to a shared
backend (e.g. Redis pub/sub) instead.

## Deploying so a remote friend can connect

For a real cross-country session (e.g. Vietnam ↔ Kyiv), run this on a small
public host behind HTTPS/WSS, then point the browser extension's "Sync
server" field at `wss://your-domain` (just the origin — the extension
appends `/ws/{room_id}` itself). Running it only on `localhost` will not be
reachable by your friend.

### Deploy to Fly.io

A `Dockerfile` and `fly.toml` are included.

```bash
cd backend
brew install flyctl   # or see https://fly.io/docs/flyctl/install/
fly auth login
fly launch --copy-config --now   # first deploy; edit `app` in fly.toml first if the name is taken
# subsequent deploys:
fly deploy
```

`fly.toml` defaults `primary_region` to `sin` (Singapore) as a rough
latency midpoint between Vietnam and Kyiv — feel free to try a couple of
regions and see which gives lower `ping`/`pong` round trips in the
extension popup. `min_machines_running = 0` means Fly stops the machine
when idle and cold-starts it on the next connection (a few hundred ms to a
couple of seconds) — set it to `1` instead if you'd rather avoid that.

Once deployed, `fly status` prints your app's URL; use `wss://<app>.fly.dev`
as the server URL in the extension popup (the `New` button hits
`https://<app>.fly.dev/rooms/new` to mint a room code).

### Other hosts

Any platform that can run a Docker container or a plain Python process
and exposes it over HTTPS/WSS works the same way (Render, Railway, a
plain VPS with Caddy/nginx as a TLS-terminating reverse proxy, etc.) —
just run `uvicorn app.main:app --host 0.0.0.0 --port 8000` behind it.
