"""In-memory registry of watch-together rooms and their WebSocket members.

A room is just a set of connected clients that should have their playback
state kept in sync. State lives purely in process memory -- if the server
restarts, rooms disappear, which is fine for a small synced-viewing party.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field

from fastapi import WebSocket

from app.models import FileFingerprint


@dataclass
class RoomMember:
    client_id: str
    websocket: WebSocket
    display_name: str = "anonymous"
    fingerprint: FileFingerprint | None = None


@dataclass
class Room:
    room_id: str
    members: dict[str, RoomMember] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    @property
    def member_count(self) -> int:
        return len(self.members)

    def fingerprints_by_client_id(self) -> dict[str, FileFingerprint]:
        return {
            client_id: member.fingerprint
            for client_id, member in self.members.items()
            if member.fingerprint is not None
        }


class RoomManager:
    """Tracks rooms and provides broadcast helpers.

    All mutating operations are async because they may run concurrently
    with other connection handlers on the event loop; the per-room lock
    keeps membership changes and broadcasts from interleaving badly.
    """

    def __init__(self) -> None:
        self._rooms: dict[str, Room] = {}
        self._registry_lock = asyncio.Lock()

    async def get_or_create_room(self, room_id: str) -> Room:
        async with self._registry_lock:
            room = self._rooms.get(room_id)
            if room is None:
                room = Room(room_id=room_id)
                self._rooms[room_id] = room
            return room

    async def join(
        self,
        room_id: str,
        client_id: str,
        websocket: WebSocket,
        display_name: str = "anonymous",
    ) -> Room:
        room = await self.get_or_create_room(room_id)
        async with room.lock:
            room.members[client_id] = RoomMember(
                client_id=client_id,
                websocket=websocket,
                display_name=display_name,
            )
        return room

    async def leave(self, room_id: str, client_id: str) -> Room | None:
        room = self._rooms.get(room_id)
        if room is None:
            return None
        async with room.lock:
            room.members.pop(client_id, None)
            is_room_empty = room.member_count == 0
        if is_room_empty:
            async with self._registry_lock:
                self._rooms.pop(room_id, None)
            return None
        return room

    async def set_fingerprint(
        self,
        room: Room,
        client_id: str,
        fingerprint: FileFingerprint,
    ) -> None:
        async with room.lock:
            member = room.members.get(client_id)
            if member is not None:
                member.fingerprint = fingerprint

    async def broadcast(
        self,
        room: Room,
        message: dict,
        exclude_client_id: str | None = None,
    ) -> None:
        async with room.lock:
            recipients = [
                member
                for client_id, member in room.members.items()
                if client_id != exclude_client_id
            ]
        for member in recipients:
            try:
                await member.websocket.send_json(message)
            except Exception:
                # A dead socket will be cleaned up by its own receive loop;
                # a single failed send should never break the whole broadcast.
                continue


room_manager = RoomManager()
