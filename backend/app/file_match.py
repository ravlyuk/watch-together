"""Compare local-file fingerprints so a room only starts when both copies match."""

from __future__ import annotations

from app.models import FileFingerprint, FileMatchResult

DURATION_TOLERANCE_SECONDS = 0.35


def compare_fingerprints(
    fingerprints_by_client_id: dict[str, FileFingerprint],
    expected_member_count: int | None = None,
) -> FileMatchResult:
    """Return whether every submitted file is the same movie.

    Filename, byte size, MIME type, SHA-256, duration, and resolution all
    have to agree. `last_modified_ms` is ignored: copying the same file to
    another laptop almost always changes that timestamp.

    When `expected_member_count` is given, every person currently in the
    room must have selected a file before playback can start.
    """

    fingerprints = list(fingerprints_by_client_id.values())
    required_count = 2 if expected_member_count is None else max(2, expected_member_count)
    if len(fingerprints) < required_count:
        return FileMatchResult(
            is_match=False,
            is_waiting_for_peer=True,
            mismatched_fields=[],
        )

    reference = fingerprints[0]
    mismatched_fields: list[str] = []
    for fingerprint in fingerprints[1:]:
        mismatched_fields.extend(_diff_fields(reference, fingerprint))

    unique_fields = list(dict.fromkeys(mismatched_fields))
    return FileMatchResult(
        is_match=not unique_fields,
        is_waiting_for_peer=False,
        mismatched_fields=unique_fields,
    )


def _diff_fields(left: FileFingerprint, right: FileFingerprint) -> list[str]:
    mismatched_fields: list[str] = []
    if left.name != right.name:
        mismatched_fields.append("name")
    if left.size_bytes != right.size_bytes:
        mismatched_fields.append("size_bytes")
    if left.mime_type != right.mime_type:
        mismatched_fields.append("mime_type")
    if left.sha256 != right.sha256:
        mismatched_fields.append("sha256")
    if abs(left.duration_seconds - right.duration_seconds) > DURATION_TOLERANCE_SECONDS:
        mismatched_fields.append("duration_seconds")
    if left.video_width != right.video_width or left.video_height != right.video_height:
        mismatched_fields.append("resolution")
    return mismatched_fields
