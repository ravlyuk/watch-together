"""FastAPI + WebSocket signaling server for synchronized playback.

The server never proxies, downloads, or stores any video content. Each
connected client is expected to be watching a stream it opened itself
(in its own browser, on its own network); this service only relays tiny
JSON control messages (play/pause/seek/ping) between the members of a
room so their local <video> elements stay in sync.

The local-file player is served from this same process. Viewers pick a
movie that already exists on their laptop; only a fingerprint of that
file is sent to the room.
"""

from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from contextlib import suppress
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import TypeAdapter, ValidationError

from app.file_match import compare_fingerprints
from app.models import (
    ClientEvent,
    ClientFile,
    ClientHello,
    ClientMessage,
    ClientPing,
    ServerFileState,
    ServerMemberEvent,
    ServerPong,
    ServerRoomState,
    ServerSync,
    generate_client_id,
    generate_room_id,
)
from app.room_manager import Room, room_manager

STATIC_DIR = Path(__file__).parent / "static"

app = FastAPI(title="watch-together sync server")

# A browser extension's content script has no fixed origin, so CORS is
# wide open here; the server exposes no sensitive data or side effects
# beyond room-scoped playback events.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

_client_message_adapter: TypeAdapter[ClientMessage] = TypeAdapter(ClientMessage)
_NO_CACHE_HEADERS = {"Cache-Control": "no-cache"}
_IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"


def _now_ms() -> int:
    return int(time.time() * 1000)


def _cache_control_for(request: Request, status_code: int) -> str | None:
    """Cache HTML and live endpoints cautiously, and versioned static files for a long time."""

    if status_code >= 400:
        return "no-store"

    path = request.url.path
    if path in {"/health", "/rooms/new"}:
        return "no-store"
    if path in {"/", "/favicon.ico"}:
        return "no-cache"
    if path.startswith("/static/"):
        if request.query_params.get("v"):
            return _IMMUTABLE_CACHE_CONTROL
        return "no-cache"
    return None


@app.middleware("http")
async def apply_cache_headers(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    response = await call_next(request)
    cache_control = _cache_control_for(request, response.status_code)
    if cache_control is not None:
        response.headers["Cache-Control"] = cache_control
    return response


@app.get("/")
def player_page() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html", headers=_NO_CACHE_HEADERS)


@app.get("/favicon.ico")
def favicon() -> FileResponse:
    return FileResponse(STATIC_DIR / "favicon.ico", headers=_NO_CACHE_HEADERS)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/rooms/new")
def create_room_id() -> dict[str, str]:
    """Convenience endpoint so the extension popup can mint a shareable code."""
    return {"room_id": generate_room_id()}


@app.websocket("/ws/{room_id}")
async def websocket_endpoint(websocket: WebSocket, room_id: str) -> None:
    await websocket.accept()

    client_id = generate_client_id()
    display_name = "anonymous"
    room = await room_manager.join(room_id, client_id, websocket, display_name)

    await websocket.send_json(
        ServerRoomState(
            room_id=room_id,
            client_id=client_id,
            member_count=room.member_count,
        ).model_dump()
    )
    await _broadcast_file_state(room)
    await room_manager.broadcast(
        room,
        ServerMemberEvent(
            type="member_joined",
            client_id=client_id,
            member_count=room.member_count,
        ).model_dump(),
        exclude_client_id=client_id,
    )

    try:
        while True:
            raw_message = await websocket.receive_json()
            await _handle_client_message(room, client_id, raw_message)
    except WebSocketDisconnect:
        pass
    finally:
        remaining_room = await room_manager.leave(room_id, client_id)
        if remaining_room is not None:
            await room_manager.broadcast(
                remaining_room,
                ServerMemberEvent(
                    type="member_left",
                    client_id=client_id,
                    member_count=remaining_room.member_count,
                ).model_dump(),
            )
            await _broadcast_file_state(remaining_room)


async def _handle_client_message(room: Room, client_id: str, raw_message: dict) -> None:
    try:
        message = _client_message_adapter.validate_python(raw_message)
    except ValidationError:
        return

    match message:
        case ClientEvent():
            await _handle_playback_event(room, client_id, message)
        case ClientPing():
            await _handle_ping(room, client_id, message)
        case ClientFile():
            await _handle_file_fingerprint(room, client_id, message)
        case ClientHello():
            pass


async def _handle_playback_event(room: Room, client_id: str, event: ClientEvent) -> None:
    match = compare_fingerprints(
        room.fingerprints_by_client_id(),
        expected_member_count=room.member_count,
    )
    has_local_file_room = bool(room.fingerprints_by_client_id())
    if has_local_file_room and not match.is_match:
        return

    sync_message = ServerSync(
        action=event.action,
        current_time_seconds=event.current_time_seconds,
        playback_rate=event.playback_rate,
        origin_client_id=client_id,
        server_sent_at_ms=_now_ms(),
    )
    await room_manager.broadcast(
        room, sync_message.model_dump(), exclude_client_id=client_id
    )


async def _handle_file_fingerprint(room: Room, client_id: str, message: ClientFile) -> None:
    await room_manager.set_fingerprint(room, client_id, message.fingerprint)
    await _broadcast_file_state(room)


async def _broadcast_file_state(room: Room) -> None:
    fingerprints = room.fingerprints_by_client_id()
    payload = ServerFileState(
        files=fingerprints,
        match=compare_fingerprints(
            fingerprints,
            expected_member_count=room.member_count,
        ),
    )
    await room_manager.broadcast(room, payload.model_dump())


async def _handle_ping(room: Room, client_id: str, ping: ClientPing) -> None:
    member = room.members.get(client_id)
    if member is None:
        return
    pong = ServerPong(
        client_sent_at_ms=ping.client_sent_at_ms,
        server_sent_at_ms=_now_ms(),
    )
    with suppress(Exception):
        await member.websocket.send_json(pong.model_dump())
