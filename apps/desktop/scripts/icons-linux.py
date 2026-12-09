#!/usr/bin/env python3
"""Build icon.icns / icon.ico from build/icon.png on Linux (no macOS sips/iconutil).

Usage: python3 scripts/icons-linux.py [build-dir]

- ICO: PNG entries at 16/24/32/48/64/128/256 (same set as icons.mjs).
- ICNS: PNG entries icp4 (16), icp5 (32), icp6 (64), ic07 (128), ic08 (256),
  ic09 (512), ic10 (1024). macOS accepts PNG data in these elements.
- Verifies both outputs by parsing them back before writing.
"""
import io
import struct
import sys
from pathlib import Path

from PIL import Image

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
ICNS_ELEMENTS = [
    ("icp4", 16),
    ("icp5", 32),
    ("icp6", 64),
    ("ic07", 128),
    ("ic08", 256),
    ("ic09", 512),
    ("ic10", 1024),
]


def png_bytes(image, size):
    resized = image.resize((size, size), Image.LANCZOS)
    buf = io.BytesIO()
    resized.save(buf, format="PNG")
    return buf.getvalue()


def build_ico(images):
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = b""
    body = b""
    for size, data in images:
        entries += struct.pack(
            "<BBBBHHII",
            0 if size >= 256 else size,
            0 if size >= 256 else size,
            0,
            0,
            1,
            32,
            len(data),
            offset,
        )
        body += data
        offset += len(data)
    return header + entries + body


def build_icns(elements):
    body = b""
    for kind, data in elements:
        body += kind.encode("ascii") + struct.pack(">I", 8 + len(data)) + data
    return b"icns" + struct.pack(">I", 8 + len(body)) + body


def verify_ico(data):
    assert len(data) > 6
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    assert (reserved, kind) == (0, 1) and count == len(ICO_SIZES)
    for index, size in enumerate(ICO_SIZES):
        entry = data[6 + index * 16 : 6 + (index + 1) * 16]
        width, _, _, _, _, _, length, offset = struct.unpack("<BBBBHHII", entry)
        assert width == (0 if size >= 256 else size)
        assert data[offset : offset + 8] == b"\x89PNG\r\n\x1a\n"
        assert offset + length <= len(data)
    return count


def verify_icns(data):
    assert data[:4] == b"icns"
    (total,) = struct.unpack(">I", data[4:8])
    assert total == len(data)
    pos = 8
    kinds = []
    while pos < len(data):
        kind = data[pos : pos + 4].decode("ascii")
        (length,) = struct.unpack(">I", data[pos + 4 : pos + 8])
        assert length >= 8 and pos + length <= len(data)
        assert data[pos + 8 : pos + 16] == b"\x89PNG\r\n\x1a\n"
        kinds.append(kind)
        pos += length
    assert kinds == [kind for kind, _ in ICNS_ELEMENTS]
    return kinds


def main():
    build_dir = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "build")
    png_path = build_dir / "icon.png"
    image = Image.open(png_path)
    assert image.size == (1024, 1024), f"icon.png must be 1024x1024, got {image.size}"
    if image.mode != "RGBA":
        image = image.convert("RGBA")

    ico = build_ico([(size, png_bytes(image, size)) for size in ICO_SIZES])
    verify_ico(ico)
    (build_dir / "icon.ico").write_bytes(ico)

    icns = build_icns([(kind, png_bytes(image, size)) for kind, size in ICNS_ELEMENTS])
    verify_icns(icns)
    (build_dir / "icon.icns").write_bytes(icns)

    print(f"[icons-linux] wrote {build_dir / 'icon.ico'} ({len(ico)} bytes, {len(ICO_SIZES)} PNG entries)")
    print(f"[icons-linux] wrote {build_dir / 'icon.icns'} ({len(icns)} bytes, {len(ICNS_ELEMENTS)} PNG entries)")


if __name__ == "__main__":
    main()
