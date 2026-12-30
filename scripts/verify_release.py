#!/usr/bin/env python3
"""Verify a built Mneme release for consistency and safe media links."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import unquote

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
STATIC_FILES = ("index.html", "app.js", "styles.css", "favicon.svg", "healthz.txt")
ALLOWED_MEDIA = ("upload/", "thumbs/", "encoded-video/")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", default=Path(__file__).resolve().parent.parent / "artifacts/current", type=Path)
    parser.add_argument("--library", required=True, type=Path)
    args = parser.parse_args()

    release = args.release.resolve()
    library = args.library.resolve()
    errors: list[str] = []
    checked_paths: set[Path] = set()

    def fail(message: str) -> None:
        errors.append(message)

    if not release.is_dir():
        print(f"release directory not found: {release}", file=sys.stderr)
        return 1
    for name in STATIC_FILES:
        if not (release / name).is_file():
            fail(f"missing static file: {name}")

    manifest = json.loads((release / "index" / "manifest.json").read_text(encoding="utf-8"))
    search = json.loads((release / "index" / "search.json").read_text(encoding="utf-8"))
    counts = manifest["counts"]
    months = manifest["months"]
    if len(months) != counts["months"]:
        fail("manifest months count mismatch")

    def check_link(link_path: Path, context: str) -> Path | None:
        if not link_path.is_symlink():
            fail(f"{context}: media path is not a symlink")
            return None
        target_text = os.readlink(link_path)
        target_path = Path(target_text)
        if not target_path.is_absolute():
            fail(f"{context}: symlink target is not absolute")
            return None
        target = target_path.resolve()
        try:
            relative = target.relative_to(library)
        except ValueError:
            fail(f"{context}: symlink target escapes library: {target}")
            return None
        if not relative.as_posix().startswith(ALLOWED_MEDIA):
            fail(f"{context}: symlink target is outside allowed media directories: {target}")
            return None
        if not target.is_file():
            fail(f"{context}: media target missing: {target}")
            return None
        checked_paths.add(link_path)
        return target

    def check_media(url: str, context: str, expect_dir: str) -> Path | None:
        if not isinstance(url, str) or not url.startswith("/"):
            fail(f"{context}: invalid media url {url!r}")
            return None
        decoded = unquote(url.split("?", 1)[0]).lstrip("/")
        parts = Path(decoded).parts
        if (
            not parts
            or parts[0] != expect_dir
            or any(part in ("", ".", "..") for part in parts)
        ):
            fail(f"{context}: unexpected media prefix or unsafe path {url!r}")
            return None
        link_path = release.joinpath(*parts)
        try:
            link_path.parent.resolve().relative_to(release)
        except ValueError:
            fail(f"{context}: media path escapes release: {url!r}")
            return None
        return check_link(link_path, context)

    total = 0
    type_counts: Counter[str] = Counter()
    fav_counts: Counter[str] = Counter()
    fav_type_counts: Counter[tuple[str, str]] = Counter()
    live_count = 0
    ids: set[str] = set()
    search_expected: list[tuple[str, str, str, str, str]] = []
    seen_months: list[str] = []

    for entry in months:
        key = entry["key"]
        seen_months.append(key)
        shard_path = release / "index" / "months" / f"{key}.json"
        if not shard_path.is_file():
            fail(f"missing month shard {key}")
            continue
        assets = json.loads(shard_path.read_text(encoding="utf-8"))
        if len(assets) != entry["count"]:
            fail(f"{key}: shard length {len(assets)} != manifest {entry['count']}")
        types = Counter(asset.get("type") for asset in assets)
        favs = sum(1 for asset in assets if asset.get("fav"))
        if types["image"] != entry["images"] or types["video"] != entry["videos"]:
            fail(f"{key}: type counts do not match manifest")
        if favs != entry["favorites"]:
            fail(f"{key}: favorite counts do not match manifest")
        if sum(1 for a in assets if a.get("type") == "image" and a.get("fav")) != entry.get("favoriteImages"):
            fail(f"{key}: favoriteImages mismatch")
        if sum(1 for a in assets if a.get("type") == "video" and a.get("fav")) != entry.get("favoriteVideos"):
            fail(f"{key}: favoriteVideos mismatch")

        previous_sort_key: tuple[str, str] | None = None
        for asset in assets:
            aid = asset.get("id", "")
            context = f"{key}/{aid}"
            if not UUID_RE.match(aid):
                fail(f"{context}: invalid id")
            if aid in ids:
                fail(f"{context}: duplicate asset id")
            ids.add(aid)
            if asset.get("month") != key:
                fail(f"{context}: month mismatch")
            taken = asset.get("takenAt", "")
            if not taken.startswith(key + "-"):
                fail(f"{context}: takenAt outside month")
            sort_key = (taken, aid)
            if previous_sort_key is not None and sort_key > previous_sort_key:
                fail(f"{context}: assets not sorted descending")
            previous_sort_key = sort_key
            if asset.get("type") not in ("image", "video"):
                fail(f"{context}: invalid type")
            for required in ("name", "takenAt", "original", "bytes"):
                if not asset.get(required):
                    fail(f"{context}: missing field {required}")
            original = asset.get("original") or {}
            check_media(original.get("url"), f"{context} original", "files")
            if not original.get("filename"):
                fail(f"{context}: missing original filename")
            if asset.get("thumb"):
                check_media(asset["thumb"], f"{context} thumb", "thumb")
            if asset.get("preview"):
                check_media(asset["preview"], f"{context} preview", "thumb")
            if asset.get("type") == "video":
                playback = asset.get("playback") or {}
                url = playback.get("url", "")
                prefix = "video" if url.startswith("/video/") else "files"
                check_media(url, f"{context} playback", prefix)
                if not isinstance(asset.get("durationMs"), int):
                    fail(f"{context}: video missing durationMs")
            if asset.get("live"):
                live_count += 1
                live = asset["live"]
                if not UUID_RE.match(live.get("id", "")):
                    fail(f"{context}: invalid live id")
                check_media(live.get("url"), f"{context} live", "files")
                if live.get("thumb"):
                    check_media(live["thumb"], f"{context} live thumb", "thumb")
                if live.get("preview"):
                    check_media(live["preview"], f"{context} live preview", "thumb")
                playback = live.get("playback") or {}
                prefix = "video" if str(playback.get("url", "")).startswith("/video/") else "files"
                check_media(playback.get("url"), f"{context} live playback", prefix)

            type_counts[asset.get("type", "")] += 1
            if asset.get("fav"):
                fav_counts[aid] += 1
                fav_type_counts[(asset.get("type", ""), aid)] += 1
            total += 1
            search_expected.append(
                (aid, asset.get("name", ""), taken[:10], asset.get("type", ""), key)
            )

    if total != counts["assets"]:
        fail(f"total assets {total} != manifest {counts['assets']}")
    if type_counts["image"] != counts["images"] or type_counts["video"] != counts["videos"]:
        fail("total type counts mismatch")
    if sum(fav_counts.values()) != counts["favorites"]:
        fail("total favorites mismatch")
    if live_count != counts["livePhotos"]:
        fail(f"live photo count {live_count} != manifest {counts['livePhotos']}")
    actual_months = sorted(seen_months, reverse=True)
    if actual_months != seen_months:
        fail("months not sorted descending")
    if seen_months != sorted((p.stem for p in (release / "index" / "months").glob("*.json")), reverse=True):
        fail("month shard files and manifest months differ")

    year_counts = Counter(key[:4] for key in seen_months for _ in range(next(e["count"] for e in months if e["key"] == key)))
    manifest_year_counts = {str(entry["year"]): entry["count"] for entry in manifest["years"]}
    if {str(k): v for k, v in year_counts.items()} != manifest_year_counts:
        fail("year counts do not match manifest")

    if search.get("fields") != ["id", "name", "date", "type", "month"]:
        fail("unexpected search fields")
    items = search.get("items", [])
    if len(items) != total:
        fail("search item count does not match asset count")
    if [tuple(item) for item in items] != search_expected:
        fail("search index content/order does not match month shards")
    if manifest.get("search", {}).get("count") != len(items):
        fail("manifest search count mismatch")

    # Ensure every entry under served media folders is a safe media symlink.
    for folder in ("files", "thumb", "video"):
        base = release / folder
        if base.is_symlink() or not base.is_dir():
            fail(f"missing or invalid media directory: {folder}")
            continue
        for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
            for dirname in dirnames:
                path = Path(dirpath) / dirname
                if path.is_symlink():
                    fail(f"unexpected symlink directory: {path.relative_to(release)}")
            for filename in filenames:
                path = Path(dirpath) / filename
                if not path.is_symlink():
                    fail(f"unexpected non-symlink media file: {path.relative_to(release)}")
                    continue
                check_link(path, str(path.relative_to(release)))

    if errors:
        print(f"FAILED: {len(errors)} error(s) in {release}", file=sys.stderr)
        for error in errors[:30]:
            print(f"  - {error}", file=sys.stderr)
        if len(errors) > 30:
            print(f"  ... and {len(errors) - 30} more", file=sys.stderr)
        return 1

    print(
        json.dumps(
            {
                "release": str(release),
                "assets": total,
                "months": len(months),
                "years": len(manifest["years"]),
                "livePhotos": live_count,
                "mediaLinks": len(checked_paths),
                "searchItems": len(items),
                "status": "ok",
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
