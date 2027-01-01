"""Pydantic v2 message models for the watch-together WebSocket protocol.

The protocol is intentionally content-agnostic: the server never sees or
touches actual video data, only lightweight playback-control events
(play / pause / seek / heartbeat) plus latency-measurement pings. Each
client is expected to load the target page itself and stream video
natively; this service only keeps two (or more) independently-playing
videos in sync.

"heartbeat" exists because play/pause/seek alone only correct drift at
those transitions -- if one side's video silently stalls/rebuffers for a
few seconds mid-playback (which fires no "pause" DOM event), nothing else
would notice the two videos have drifted apart. Heartbeats are periodic
"here's roughly where I am" snapshots that let the other side self-correct.

Local-file rooms also exchange a fingerprint of each person's movie
(name, size, hash, duration, resolution). The file itself never leaves
the laptop.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, Field

PlaybackAction = Literal["play", "pause", "seek", "heartbeat"]


class ClientEvent(BaseModel):
    """A playback event reported by a client after it happened locally."""

    type: Literal["event"] = "event"
    action: PlaybackAction
    current_time_seconds: Annotated[float, Field(ge=0)]
    playback_rate: Annotated[float, Field(gt=0)] = 1.0


class ClientPing(BaseModel):
    """Used by clients to measure round-trip latency to the server."""

    type: Literal["ping"] = "ping"
    client_sent_at_ms: int


class ClientHello(BaseModel):
    """Optional identification message sent right after connecting."""

    type: Literal["hello"] = "hello"
    display_name: str = "anonymous"


class FileFingerprint(BaseModel):
    """Identity of a movie file that stays on the viewer's own machine."""

    name: str = Field(min_length=1, max_length=512)
    size_bytes: Annotated[int, Field(ge=0)]
    mime_type: str = Field(min_length=1, max_length=255)
    sha256: str = Field(min_length=64, max_length=64, pattern=r"^[a-f0-9]{64}$")
    duration_seconds: Annotated[float, Field(ge=0)]
    video_width: Annotated[int, Field(ge=0)]
    video_height: Annotated[int, Field(ge=0)]
    last_modified_ms: Annotated[int, Field(ge=0)] = 0
    video_codec: str = Field(default="", max_length=64)
    audio_codec: str = Field(default="", max_length=128)
    bitrate_bps: Annotated[int, Field(ge=0)] = 0


class ClientFile(BaseModel):
    """A client announcing the local file it selected for this room."""

    type: Literal["file"] = "file"
    fingerprint: FileFingerprint


ClientMessage = Annotated[
    ClientEvent | ClientPing | ClientHello | ClientFile,
    Field(discriminator="type"),
]


class ServerSync(BaseModel):
    """Broadcast to every other client in the room when one client acts."""

    type: Literal["sync"] = "sync"
    action: PlaybackAction
    current_time_seconds: float
    playback_rate: float
    origin_client_id: str
    server_sent_at_ms: int


class ServerPong(BaseModel):
    """Reply to a ClientPing, echoing the client's timestamp back."""

    type: Literal["pong"] = "pong"
    client_sent_at_ms: int
    server_sent_at_ms: int


class ServerRoomState(BaseModel):
    """Sent to a newly-joined client so it knows who else is present."""

    type: Literal["room_state"] = "room_state"
    room_id: str
    client_id: str
    member_count: int


class ServerMemberEvent(BaseModel):
    """Broadcast when a client joins or leaves the room."""

    type: Literal["member_joined", "member_left"]
    client_id: str
    member_count: int


class FileMatchResult(BaseModel):
    """Outcome of comparing every fingerprint currently in the room."""

    is_match: bool
    is_waiting_for_peer: bool
    mismatched_fields: list[str]


class ServerFileState(BaseModel):
    """Broadcast whenever someone selects a file or the match result changes."""

    type: Literal["file_state"] = "file_state"
    files: dict[str, FileFingerprint]
    match: FileMatchResult


def generate_client_id() -> str:
    return uuid4().hex[:12]


def generate_room_id() -> str:
    return uuid4().hex[:8]
