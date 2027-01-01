from app.file_match import compare_fingerprints
from app.models import FileFingerprint


def _fingerprint(**overrides: object) -> FileFingerprint:
    payload = {
        "name": "movie.mp4",
        "size_bytes": 1_024_000,
        "mime_type": "video/mp4",
        "sha256": "a" * 64,
        "duration_seconds": 120.0,
        "video_width": 1920,
        "video_height": 1080,
        "last_modified_ms": 1,
    }
    payload.update(overrides)
    return FileFingerprint.model_validate(payload)


def test_waits_until_both_people_select_a_file() -> None:
    result = compare_fingerprints({"a": _fingerprint()})
    assert result.is_waiting_for_peer is True
    assert result.is_match is False


def test_identical_files_match_even_if_copied_at_different_times() -> None:
    result = compare_fingerprints(
        {
            "a": _fingerprint(last_modified_ms=10),
            "b": _fingerprint(last_modified_ms=99),
        }
    )
    assert result.is_match is True
    assert result.mismatched_fields == []


def test_different_hash_or_size_is_a_mismatch() -> None:
    result = compare_fingerprints(
        {
            "a": _fingerprint(),
            "b": _fingerprint(sha256="b" * 64, size_bytes=2_048_000),
        }
    )
    assert result.is_match is False
    assert "sha256" in result.mismatched_fields
    assert "size_bytes" in result.mismatched_fields


def test_waits_until_every_room_member_selects_a_file() -> None:
    result = compare_fingerprints(
        {
            "a": _fingerprint(),
            "b": _fingerprint(),
        },
        expected_member_count=3,
    )
    assert result.is_waiting_for_peer is True
    assert result.is_match is False
