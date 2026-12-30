from __future__ import annotations

import csv
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from exporter.export_index import library_path


class LibraryPathTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.library = self.root / "immich-volume" / "library"
        self.release = self.root / "release"
        self.app = self.root / "app"
        for relative in (
            "upload/asset/photo.jpg",
            "thumbs/asset/thumb.webp",
            "thumbs/asset/preview.jpg",
        ):
            path = self.library / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"media")
        self.app.mkdir()
        for name in ("index.html", "app.js", "styles.css", "favicon.svg"):
            (self.app / name).write_text("", encoding="utf-8")

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def make_release(self) -> None:
        row = {
            "id": "12345678-1234-1234-1234-123456789abc",
            "type": "IMAGE",
            "original_file_name": "photo.jpg",
            "original_path": "/data/upload/asset/photo.jpg",
            "taken_at_local": "2024-01-02T12:00:00",
            "file_created_at_utc": "",
            "is_favorite": "false",
            "thumb_path": "/data/thumbs/asset/thumb.webp",
            "preview_path": "/data/thumbs/asset/preview.jpg",
            "live_id": "",
            "live_file_name": "",
            "live_original_path": "",
        }
        csv_path = self.root / "assets.csv"
        with csv_path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=row.keys())
            writer.writeheader()
            writer.writerow(row)
        exporter = Path(__file__).resolve().parents[1] / "exporter" / "export_index.py"
        result = subprocess.run(
            [
                sys.executable,
                str(exporter),
                "--csv",
                str(csv_path),
                "--library",
                str(self.library),
                "--app-dir",
                str(self.app),
                "--output",
                str(self.release),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def run_verifier(self) -> subprocess.CompletedProcess[str]:
        command = [
            sys.executable,
            str(Path(__file__).resolve().parents[1] / "scripts" / "verify_release.py"),
            "--release",
            str(self.release),
            "--library",
            str(self.library),
        ]
        return subprocess.run(command, capture_output=True, text=True, check=False)

    def test_validates_same_host_library_and_missing_media(self) -> None:
        self.make_release()

        original_link = self.release / "files/12345678-1234-1234-1234-123456789abc/photo.jpg"
        self.assertEqual(
            original_link.readlink(),
            (self.library / "upload/asset/photo.jpg").resolve(),
        )
        self.assertEqual(self.run_verifier().returncode, 0)

        (self.library / "thumbs/asset/thumb.webp").unlink()
        failed = self.run_verifier()
        self.assertEqual(failed.returncode, 1)
        self.assertIn("media target missing", failed.stderr)

    def test_rejects_library_symlink_into_unapproved_directory(self) -> None:
        outside = self.library.parent / "other/photo.jpg"
        outside.parent.mkdir(parents=True)
        outside.write_bytes(b"not allowed")
        link = self.library / "upload/asset/escape.jpg"
        link.symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "escapes library"):
            library_path("/data/upload/asset/escape.jpg", self.library)


if __name__ == "__main__":
    unittest.main()
