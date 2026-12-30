#!/usr/bin/env python3
"""Build the static JSON index and restricted media symlink tree.

The exporter only reads:
  * a CSV produced by exporter/query_assets.sql
  * original files, thumbnails and optional transcodes under the Immich library

It writes a new, self-contained release directory under <release-root>/releases
and switches <release-root>/current atomically once the build is complete.
No Immich service or database is started by this script.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import posixpath
import re
import shutil
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

SCHEMA_VERSION = 1
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DATETIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$")
STATIC_FILES = ("index.html", "app.js", "styles.css", "favicon.svg")
ALLOWED_MEDIA = ("upload/", "thumbs/", "encoded-video/")


def log(message: str) -> None:
    print(f"[export] {message}", file=sys.stderr, flush=True)


def parse_bool(value: str) -> bool:
    return value.strip().lower() in ("t", "true", "1", "yes")


def parse_int(value: str | None) -> int | None:
    if value is None or value.strip() == "":
        return None
    return int(value)


def parse_float(value: str | None) -> float | None:
    if value is None or value.strip() == "":
        return None
    number = float(value)
    if not math.isfinite(number):
        return None
    return number


def clean_text(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def library_path(logical_path: str | None, library_root: Path) -> tuple[str, Path] | None:
    """Map an Immich /data/... path to a verified path inside library_root."""
    if not logical_path:
        return None
    if not logical_path.startswith("/data/"):
        raise ValueError(f"unexpected logical path prefix: {logical_path!r}")
    relative = logical_path[len("/data/") :]
    normalized = posixpath.normpath(relative)
    if normalized in ("", ".", "..") or normalized.startswith("../") or normalized.startswith("/"):
        raise ValueError(f"unsafe logical path: {logical_path!r}")
    if not normalized.startswith(ALLOWED_MEDIA):
        raise ValueError(f"path outside allowed media directories: {logical_path!r}")
    candidate = (library_root / normalized).resolve()
    root = library_root.resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise ValueError(f"path escapes library root: {logical_path!r}") from exc
    resolved_relative = candidate.relative_to(root).as_posix()
    if not resolved_relative.startswith(ALLOWED_MEDIA):
        raise ValueError(f"path resolves outside allowed media directories: {logical_path!r}")
    if not candidate.is_file():
        return None
    return normalized, candidate


def safe_link_name(original_name: str, asset_id: str, original_path: Path) -> str:
    """Return a single safe path segment for the symlink name / download URL."""
    name = original_name.replace("\\", "/").rsplit("/", 1)[-1].strip()
    extension = original_path.suffix.lstrip(".")
    if name in ("", ".", ".."):
        name = f"{asset_id}.{extension}" if extension else asset_id
    if name.startswith("."):
        name = "_" + name
    if len(name.encode("utf-8")) > 240:
        name = f"{asset_id}.{extension}" if extension else asset_id
    if "/" in name or "\x00" in name:
        name = f"{asset_id}.{extension}" if extension else asset_id
    return name


def ensure_symlink(link_path: Path, target: Path) -> None:
    link_path.parent.mkdir(parents=True, exist_ok=True)
    if link_path.is_symlink():
        if Path(os.readlink(link_path)) == target:
            return
        link_path.unlink()
    elif link_path.exists():
        if link_path.resolve() == target:
            return
        link_path.unlink()
    os.symlink(str(target), str(link_path))


def media_url(asset_id: str, filename: str) -> str:
    return f"/files/{asset_id}/{quote(filename, safe='')}"


def first_value(row: dict[str, str], key: str) -> str | None:
    value = row.get(key)
    return value if value not in (None, "") else None


def write_json(path: Path, data: Any, *, pretty: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        if pretty:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        else:
            json.dump(data, handle, ensure_ascii=False, separators=(",", ":"))


def verify_release_dir(release: Path, library: Path) -> None:
    verifier = Path(__file__).resolve().parent.parent / "scripts" / "verify_release.py"
    subprocess.run(
        [
            sys.executable,
            str(verifier),
            "--release",
            str(release),
            "--library",
            str(library),
        ],
        check=True,
    )


def load_rows(csv_path: Path) -> list[dict[str, str]]:
    with csv_path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise ValueError("CSV has no header row")
        required = {
            "id", "type", "original_file_name", "original_path", "taken_at_local",
            "file_created_at_utc", "is_favorite", "thumb_path", "preview_path",
            "live_id", "live_file_name", "live_original_path",
        }
        missing = sorted(required - set(reader.fieldnames))
        if missing:
            raise ValueError(f"CSV is missing columns: {', '.join(missing)}")
        return [dict(row) for row in reader]


def build_release(
    *,
    rows: list[dict[str, str]],
    library_root: Path,
    app_dir: Path,
    dest: Path,
    generated_at: str,
    immich_version: str | None,
    database_version: str | None,
) -> dict[str, Any]:
    library_root = library_root.resolve()
    if not library_root.is_dir():
        raise FileNotFoundError(f"library root not found: {library_root}")

    dest.mkdir(parents=True, exist_ok=False)
    for folder in ("index/months", "thumb", "files", "video"):
        (dest / folder).mkdir(parents=True, exist_ok=True)
    os.chmod(dest, 0o755)

    for static_name in STATIC_FILES:
        source = app_dir / static_name
        if not source.is_file():
            raise FileNotFoundError(f"static app file not found: {source}")
        target = dest / static_name
        shutil.copyfile(source, target)
        os.chmod(target, 0o644)
    (dest / "healthz.txt").write_text("ok\n", encoding="utf-8")

    warnings: Counter[str] = Counter()
    months: dict[str, list[dict[str, Any]]] = defaultdict(list)
    seen_ids: set[str] = set()
    live_cache: dict[str, dict[str, Any]] = {}
    skipped = 0
    total_bytes = 0
    count_type = Counter()
    count_favorites = 0
    count_gps = 0
    count_live = 0
    min_taken = ""
    max_taken = ""
    month_stats: dict[str, Counter[str]] = defaultdict(Counter)

    for row in rows:
        asset_id = (row.get("id") or "").strip()
        if not UUID_RE.match(asset_id):
            raise ValueError(f"invalid asset id in CSV: {asset_id!r}")
        if asset_id in seen_ids:
            raise ValueError(f"duplicate asset id in CSV: {asset_id}")
        seen_ids.add(asset_id)

        raw_type = (row.get("type") or "").strip()
        if raw_type == "IMAGE":
            media_type = "image"
        elif raw_type == "VIDEO":
            media_type = "video"
        else:
            raise ValueError(f"unexpected asset type for {asset_id}: {raw_type!r}")

        taken_at = (row.get("taken_at_local") or "").strip()
        if not DATETIME_RE.match(taken_at):
            raise ValueError(f"invalid taken_at_local for {asset_id}: {taken_at!r}")
        month_key = taken_at[:7]
        date_key = taken_at[:10]
        if not DATE_RE.match(date_key):
            raise ValueError(f"invalid local date for {asset_id}: {taken_at!r}")

        try:
            original = library_path(row.get("original_path"), library_root)
        except ValueError as exc:
            log(f"WARN skipping {asset_id}: {exc}")
            warnings["invalid_original_path"] += 1
            skipped += 1
            continue
        if original is None:
            log(f"WARN skipping {asset_id}: original file missing")
            warnings["missing_original"] += 1
            skipped += 1
            continue
        _, original_file = original

        original_name = (row.get("original_file_name") or "").strip() or original_file.name
        link_name = safe_link_name(original_name, asset_id, original_file)
        if link_name != original_name:
            warnings["renamed_for_url"] += 1
        original_url = media_url(asset_id, link_name)
        ensure_symlink(dest / "files" / asset_id / link_name, original_file)

        # Thumbnail and larger preview are reused as-is from Immich.
        thumb_url: str | None = None
        preview_url: str | None = None
        try:
            thumb = library_path(row.get("thumb_path"), library_root)
        except ValueError as exc:
            log(f"WARN {asset_id} thumbnail: {exc}")
            warnings["invalid_thumb_path"] += 1
            thumb = None
        if thumb is not None:
            ensure_symlink(dest / "thumb" / f"{asset_id}.webp", thumb[1])
            thumb_url = f"/thumb/{asset_id}.webp"
        else:
            warnings["missing_thumb"] += 1

        try:
            preview = library_path(row.get("preview_path"), library_root)
        except ValueError as exc:
            log(f"WARN {asset_id} preview: {exc}")
            warnings["invalid_preview_path"] += 1
            preview = None
        if preview is not None:
            ensure_symlink(dest / "thumb" / f"{asset_id}.jpg", preview[1])
            preview_url = f"/thumb/{asset_id}.jpg"
        else:
            warnings["missing_preview"] += 1

        size = original_file.stat().st_size
        width = parse_int(row.get("width")) or parse_int(row.get("exif_width"))
        height = parse_int(row.get("height")) or parse_int(row.get("exif_height"))
        duration_ms = parse_int(row.get("duration_ms"))
        is_fav = parse_bool(row.get("is_favorite") or "")

        record: dict[str, Any] = {
            "id": asset_id,
            "type": media_type,
            "name": link_name,
            "month": month_key,
            "takenAt": taken_at,
            "fav": is_fav,
            "width": width,
            "height": height,
            "bytes": size,
            "thumb": thumb_url,
            "preview": preview_url,
            "original": {"filename": link_name, "url": original_url},
        }
        taken_at_utc = (row.get("file_created_at_utc") or "").strip()
        if taken_at_utc:
            record["takenAtUtc"] = taken_at_utc

        # Optional transcoded MP4 (Immich encoded-video) for browser playback.
        playback_url: str | None = None
        playback_transcoded = False
        try:
            encoded = library_path(row.get("encoded_path"), library_root)
        except ValueError as exc:
            log(f"WARN {asset_id} encoded video: {exc}")
            warnings["invalid_encoded_path"] += 1
            encoded = None
        if encoded is not None:
            ensure_symlink(dest / "video" / f"{asset_id}.mp4", encoded[1])
            playback_url = f"/video/{asset_id}.mp4"
            playback_transcoded = True

        if media_type == "video":
            record["durationMs"] = duration_ms
            record["playback"] = {
                "url": playback_url or original_url,
                "transcoded": playback_transcoded,
            }

        # Optional live photo video (a hidden Immich asset referenced by livePhotoVideoId).
        live_id = (row.get("live_id") or "").strip()
        if live_id:
            if not UUID_RE.match(live_id):
                raise ValueError(f"invalid live video id for {asset_id}: {live_id!r}")
            live_record = live_cache.get(live_id)
            if live_record is None:
                live_original = None
                try:
                    live_original = library_path(row.get("live_original_path"), library_root)
                except ValueError as exc:
                    log(f"WARN {asset_id} live video path: {exc}")
                    warnings["invalid_live_path"] += 1
                if live_original is None:
                    warnings["missing_live_video"] += 1
                else:
                    live_name_raw = (row.get("live_file_name") or "").strip() or live_original[1].name
                    live_name = safe_link_name(live_name_raw, live_id, live_original[1])
                    live_original_url = media_url(live_id, live_name)
                    ensure_symlink(dest / "files" / live_id / live_name, live_original[1])
                    live_record = {
                        "id": live_id,
                        "filename": live_name,
                        "url": live_original_url,
                        "durationMs": parse_int(row.get("live_duration_ms")),
                        "thumb": None,
                        "preview": None,
                        "playback": {"url": live_original_url, "transcoded": False},
                    }
                    live_thumb = library_path(row.get("live_thumb_path"), library_root)
                    if live_thumb is not None:
                        ensure_symlink(dest / "thumb" / f"{live_id}.webp", live_thumb[1])
                        live_record["thumb"] = f"/thumb/{live_id}.webp"
                    live_preview = library_path(row.get("live_preview_path"), library_root)
                    if live_preview is not None:
                        ensure_symlink(dest / "thumb" / f"{live_id}.jpg", live_preview[1])
                        live_record["preview"] = f"/thumb/{live_id}.jpg"
                    live_encoded = library_path(row.get("live_encoded_path"), library_root)
                    if live_encoded is not None:
                        ensure_symlink(dest / "video" / f"{live_id}.mp4", live_encoded[1])
                        live_record["playback"] = {
                            "url": f"/video/{live_id}.mp4",
                            "transcoded": True,
                        }
                    live_cache[live_id] = live_record
                    count_live += 1
            if live_record is not None:
                record["live"] = live_record

        # EXIF subset (only non-empty values are emitted).
        exif: dict[str, Any] = {}
        for key, column, caster in (
            ("make", "make", clean_text),
            ("model", "model", clean_text),
            ("lens", "lens_model", clean_text),
            ("aperture", "f_number", parse_float),
            ("focalLength", "focal_length", parse_float),
            ("iso", "iso", parse_int),
            ("exposureTime", "exposure_time", clean_text),
            ("fps", "fps", parse_float),
            ("orientation", "orientation", clean_text),
            ("timeZone", "time_zone", clean_text),
        ):
            try:
                value = caster(row.get(column))
            except (TypeError, ValueError):
                value = None
            if value is not None and value != "":
                exif[key] = value
        if exif:
            record["exif"] = exif

        # GPS / place.
        latitude = parse_float(row.get("latitude"))
        longitude = parse_float(row.get("longitude"))
        if latitude is not None and longitude is not None:
            if not (-90 <= latitude <= 90 and -180 <= longitude <= 180) or (latitude == 0 and longitude == 0):
                latitude = None
                longitude = None
        location: dict[str, Any] = {}
        if latitude is not None and longitude is not None:
            location["lat"] = round(latitude, 6)
            location["lon"] = round(longitude, 6)
            count_gps += 1
        for key, column in (("city", "city"), ("state", "state"), ("country", "country")):
            value = clean_text(row.get(column))
            if value:
                location[key] = value
        if location:
            record["location"] = location

        description = clean_text(row.get("description"))
        if description:
            record["description"] = description

        stack_id = (row.get("stack_id") or "").strip()
        if stack_id and UUID_RE.match(stack_id):
            record["stack"] = stack_id

        months[month_key].append(record)

        stats = month_stats[month_key]
        stats["count"] += 1
        stats["images" if media_type == "image" else "videos"] += 1
        if is_fav:
            stats["favorites"] += 1
            stats["favoriteImages" if media_type == "image" else "favoriteVideos"] += 1
            count_favorites += 1
        count_type[media_type] += 1
        total_bytes += size
        if not min_taken or taken_at < min_taken:
            min_taken = taken_at
        if not max_taken or taken_at > max_taken:
            max_taken = taken_at

    if not seen_ids:
        raise ValueError("CSV contains no rows")

    # Sort each month chronologically descending; rows are already sorted, but
    # keep this explicit so the output stays deterministic for any CSV order.
    month_keys_desc = sorted(months.keys(), reverse=True)
    for key in month_keys_desc:
        months[key].sort(key=lambda item: (item["takenAt"], item["id"]), reverse=True)
        write_json(dest / "index" / "months" / f"{key}.json", months[key])

    search_items = [
        [item["id"], item["name"], item["takenAt"][:10], item["type"], key]
        for key in month_keys_desc
        for item in months[key]
    ]
    write_json(
        dest / "index" / "search.json",
        {"fields": ["id", "name", "date", "type", "month"], "items": search_items},
    )

    month_entries = []
    for key in sorted(months.keys(), reverse=True):
        stats = month_stats[key]
        month_entries.append(
            {
                "key": key,
                "year": int(key[:4]),
                "month": int(key[5:7]),
                "count": stats["count"],
                "images": stats["images"],
                "videos": stats["videos"],
                "favorites": stats["favorites"],
                "favoriteImages": stats["favoriteImages"],
                "favoriteVideos": stats["favoriteVideos"],
            }
        )

    years_counter: Counter[int] = Counter()
    for entry in month_entries:
        years_counter[entry["year"]] += entry["count"]
    years = [{"year": year, "count": years_counter[year]} for year in sorted(years_counter, reverse=True)]

    manifest: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": generated_at,
        "source": {
            "immichVersion": immich_version or "unknown",
            "databaseVersion": database_version or "unknown",
        },
        "counts": {
            "assets": len(seen_ids) - skipped,
            "images": count_type["image"],
            "videos": count_type["video"],
            "favorites": count_favorites,
            "withGps": count_gps,
            "livePhotos": count_live,
            "months": len(month_entries),
            "years": len(years),
            "skipped": skipped,
            "totalBytes": total_bytes,
        },
        "range": {"first": min_taken, "last": max_taken},
        "years": years,
        "months": month_entries,
        "search": {"file": "search.json", "count": len(search_items)},
        "warnings": dict(sorted(warnings.items())),
    }
    write_json(dest / "index" / "manifest.json", manifest, pretty=True)

    # Self-check before publish.
    published = sum(entry["count"] for entry in month_entries)
    if published != len(search_items) or published != len(seen_ids) - skipped:
        raise AssertionError("asset count mismatch between manifest, search and month shards")
    for entry in month_entries:
        shard = dest / "index" / "months" / f"{entry['key']}.json"
        if not shard.is_file() or shard.stat().st_size == 0:
            raise AssertionError(f"missing month shard: {shard}")

    log(
        f"built {published} assets ({count_type['image']} images, {count_type['video']} videos, "
        f"{count_live} live photos) across {len(month_entries)} months"
    )
    if skipped or warnings:
        log("warnings: " + json.dumps(dict(sorted(warnings.items())), ensure_ascii=False))
    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the Mneme static release from exported CSV.")
    parser.add_argument("--csv", required=True, type=Path, help="CSV produced by query_assets.sql")
    parser.add_argument("--library", default=Path("/srv/immich-backup/library"), type=Path)
    parser.add_argument("--app-dir", default=Path(__file__).resolve().parent.parent / "app", type=Path)
    parser.add_argument("--release-root", default=Path(__file__).resolve().parent.parent / "artifacts", type=Path)
    parser.add_argument("--output", type=Path, help="Write a standalone release here instead of switching current")
    parser.add_argument("--keep", type=int, default=2, help="Number of releases to keep (including current)")
    parser.add_argument("--generated-at", help="Override manifest timestamp (UTC ISO-8601)")
    parser.add_argument("--immich-version", help="Immich version label for the manifest")
    parser.add_argument("--database-version", help="PostgreSQL version label for the manifest")
    args = parser.parse_args(argv)

    generated_at = args.generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = load_rows(args.csv)
    log(f"loaded {len(rows)} CSV rows")

    if args.output:
        if args.output.exists() and any(args.output.iterdir()):
            parser.error(f"--output directory is not empty: {args.output}")
        args.output.mkdir(parents=True, exist_ok=True)
        # build_release expects a non-existent directory; use a sibling staging dir.
        staging = args.output.parent / (args.output.name + ".building")
        if staging.exists():
            shutil.rmtree(staging)
        try:
            manifest = build_release(
                rows=rows,
                library_root=args.library,
                app_dir=args.app_dir,
                dest=staging,
                generated_at=generated_at,
                immich_version=args.immich_version,
                database_version=args.database_version,
            )
            verify_release_dir(staging, args.library)
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        if args.output.exists():
            args.output.rmdir()
        staging.rename(args.output)
        print(json.dumps({"release": str(args.output), "counts": manifest["counts"]}, ensure_ascii=False))
        return 0

    release_root = args.release_root
    releases_dir = release_root / "releases"
    releases_dir.mkdir(parents=True, exist_ok=True)
    release_name = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    candidate = releases_dir / release_name
    suffix = 2
    while candidate.exists() or candidate.is_symlink():
        candidate = releases_dir / f"{release_name}-{suffix}"
        suffix += 1
    release_dir = candidate
    try:
        manifest = build_release(
            rows=rows,
            library_root=args.library,
            app_dir=args.app_dir,
            dest=release_dir,
            generated_at=generated_at,
            immich_version=args.immich_version,
            database_version=args.database_version,
        )
        verify_release_dir(release_dir, args.library)
    except BaseException:
        shutil.rmtree(release_dir, ignore_errors=True)
        raise

    current_link = release_root / "current"
    tmp_link = release_root / f".current-{os.getpid()}"
    if tmp_link.is_symlink() or tmp_link.exists():
        tmp_link.unlink()
    os.symlink(f"releases/{release_dir.name}", tmp_link)
    if current_link.exists() and not current_link.is_symlink():
        raise RuntimeError(f"refusing to replace non-symlink {current_link}")
    os.replace(tmp_link, current_link)

    # Retain current + newest previous releases; never touch non-release entries.
    keep = max(1, args.keep)
    release_dirs = sorted(
        [entry for entry in releases_dir.iterdir() if entry.is_dir() and not entry.name.startswith(".")],
        key=lambda entry: entry.name,
        reverse=True,
    )
    removable = [entry for entry in release_dirs if entry.name != release_dir.name]
    for old in removable[max(0, keep - 1) :]:
        shutil.rmtree(old, ignore_errors=True)

    print(
        json.dumps(
            {
                "release": str(release_dir),
                "current": str(current_link),
                "counts": manifest["counts"],
                "warnings": manifest["warnings"],
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
