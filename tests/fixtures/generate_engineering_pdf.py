#!/usr/bin/env python3
"""
Clean-room generator for a specification-compliant ISO 32000-1 (PDF 1.5) Vector Engineering Drawing fixture
(`masterplan_site_v1.pdf`).
Includes:
- PDF Optional Content Groups (/OCG) preserving CAD layers: A-WALL, A-CURTAIN, A-ROAD, A-PLOT, A-GREEN, A-TEXT
- FlateDecode (zlib) compressed vector content stream (1:100 architectural scale on A3 landscape 841.89 x 595.28 pt)
- Building walls, cubic Bezier curved glass curtain wall, masterplan roads, land parcel & greenbelt polygons,
  and UTF-16BE Chinese + ASCII engineering text annotations.
Zero third-party copyright restrictions.
"""
from pathlib import Path
import zlib

OUT_PATH = Path(__file__).resolve().parent / "masterplan_site_v1.pdf"

PT_PER_MM = 72.0 / 25.4  # ~2.83464567 pt/mm


def mm_to_pt(mm_on_paper: float) -> float:
    return mm_on_paper * PT_PER_MM


def model_m_to_pt(x_m: float, y_m: float, origin_mm=(210.0, 148.0), scale=100.0):
    """Maps local meter coordinates at 1:100 scale onto A3 paper PDF points."""
    px_mm = origin_mm[0] + (x_m * 1000.0) / scale
    py_mm = origin_mm[1] + (y_m * 1000.0) / scale
    return mm_to_pt(px_mm), mm_to_pt(py_mm)


def utf16be_hex(text: str) -> str:
    raw = b"\xfe\xff" + text.encode("utf-16-be")
    return "<" + raw.hex().upper() + ">"


def build_content_stream() -> bytes:
    cmds = []
    # Full-page white paper background (should be ignored as paper backdrop by vector CAD extractor)
    cmds.append("q 1 1 1 rg 0 0 1190.55 841.89 re f Q")

    # 1. Layer A-PLOT: Land parcel redline (-28,-18) to (28,18) m
    p_sw = model_m_to_pt(-28, -18)
    p_se = model_m_to_pt(28, -18)
    p_ne = model_m_to_pt(28, 18)
    p_nw = model_m_to_pt(-28, 18)
    cmds.append("/OC /MC_PLOT BDC")
    cmds.append("0.55 0.62 0.68 RG 0.8 w")
    cmds.append(
        f"{p_sw[0]:.2f} {p_sw[1]:.2f} m {p_se[0]:.2f} {p_se[1]:.2f} l "
        f"{p_ne[0]:.2f} {p_ne[1]:.2f} l {p_nw[0]:.2f} {p_nw[1]:.2f} l s"
    )
    cmds.append("EMC")

    # 2. Layer A-GREEN: North ecological greenbelt (-16, 9) to (16, 15) m
    g1 = model_m_to_pt(-16, 9)
    g2 = model_m_to_pt(16, 9)
    g3 = model_m_to_pt(16, 15)
    g4 = model_m_to_pt(-16, 15)
    cmds.append("/OC /MC_GREEN BDC")
    cmds.append("0.22 0.68 0.34 RG 0.7 w")
    cmds.append(
        f"{g1[0]:.2f} {g1[1]:.2f} m {g2[0]:.2f} {g2[1]:.2f} l "
        f"{g3[0]:.2f} {g3[1]:.2f} l {g4[0]:.2f} {g4[1]:.2f} l h S"
    )
    cmds.append("EMC")

    # 3. Layer A-WALL: Main building U-frame (East, North, West exterior walls + interior core)
    w_se = model_m_to_pt(16, -6)
    w_ne = model_m_to_pt(16, 6)
    w_nw = model_m_to_pt(-16, 6)
    w_sw = model_m_to_pt(-16, -6)
    c1 = model_m_to_pt(-5, -2)
    c2 = model_m_to_pt(5, -2)
    c3 = model_m_to_pt(5, 3)
    c4 = model_m_to_pt(-5, 3)
    cmds.append("/OC /MC_WALL BDC")
    cmds.append("0.15 0.20 0.28 RG 1.4 w")
    cmds.append(
        f"{w_se[0]:.2f} {w_se[1]:.2f} m {w_ne[0]:.2f} {w_ne[1]:.2f} l "
        f"{w_nw[0]:.2f} {w_nw[1]:.2f} l {w_sw[0]:.2f} {w_sw[1]:.2f} l S"
    )
    cmds.append(
        f"{c1[0]:.2f} {c1[1]:.2f} m {c2[0]:.2f} {c2[1]:.2f} l "
        f"{c3[0]:.2f} {c3[1]:.2f} l {c4[0]:.2f} {c4[1]:.2f} l s"
    )
    cmds.append("EMC")

    # 4. Layer A-CURTAIN: South curved glass curtain wall from (-16,-6) bowing south to (16,-6) via cubic Bezier
    ctrl1 = model_m_to_pt(-6, -10.2)
    ctrl2 = model_m_to_pt(6, -10.2)
    cmds.append("/OC /MC_CURTAIN BDC")
    cmds.append("0.12 0.65 0.88 RG 1.2 w")
    cmds.append(
        f"{w_sw[0]:.2f} {w_sw[1]:.2f} m "
        f"{ctrl1[0]:.2f} {ctrl1[1]:.2f} {ctrl2[0]:.2f} {ctrl2[1]:.2f} {w_se[0]:.2f} {w_se[1]:.2f} c S"
    )
    cmds.append("EMC")

    # 5. Layer A-ROAD: Perimeter masterplan road centerline
    r1 = model_m_to_pt(-23, 14)
    r2 = model_m_to_pt(-23, -14)
    r3 = model_m_to_pt(23, -14)
    r4 = model_m_to_pt(23, 14)
    cmds.append("/OC /MC_ROAD BDC")
    cmds.append("0.45 0.48 0.52 RG 1.1 w")
    cmds.append(
        f"{r1[0]:.2f} {r1[1]:.2f} m {r2[0]:.2f} {r2[1]:.2f} l "
        f"{r3[0]:.2f} {r3[1]:.2f} l {r4[0]:.2f} {r4[1]:.2f} l S"
    )
    cmds.append("EMC")

    # 6. Layer A-TEXT: Chinese UTF-16BE + ASCII engineering labels
    t_bldg = model_m_to_pt(-3.5, 0.5)
    t_curtain = model_m_to_pt(-3.0, -8.5)
    t_road = model_m_to_pt(-4.0, -13.5)
    t_code = model_m_to_pt(8.0, 3.8)
    cmds.append("/OC /MC_TEXT BDC")
    cmds.append("0.1 0.1 0.1 rg")
    cmds.append(f"BT /F1 9 Tf 1 0 0 1 {t_bldg[0]:.2f} {t_bldg[1]:.2f} Tm {utf16be_hex('科研综合楼')} Tj ET")
    cmds.append(f"BT /F1 8 Tf 1 0 0 1 {t_curtain[0]:.2f} {t_curtain[1]:.2f} Tm {utf16be_hex('南向弧形幕墙')} Tj ET")
    cmds.append(f"BT /F1 8 Tf 1 0 0 1 {t_road[0]:.2f} {t_road[1]:.2f} Tm {utf16be_hex('园区环路 RD-01')} Tj ET")
    cmds.append(f"BT /F1 8 Tf 1 0 0 1 {t_code[0]:.2f} {t_code[1]:.2f} Tm (BLDG-A01 1:100) Tj ET")
    cmds.append("EMC")

    plain = ("\n".join(cmds) + "\n").encode("ascii")
    return zlib.compress(plain, level=9)


def build_pdf_bytes() -> bytes:
    compressed_stream = build_content_stream()

    objects: list[tuple[int, bytes]] = [
        (
            1,
            b"<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R 8 0 R 9 0 R 10 0 R 11 0 R] "
            b"/D << /ON [6 0 R 7 0 R 8 0 R 9 0 R 10 0 R 11 0 R] >> >> >>",
        ),
        (2, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
        (
            3,
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1190.55 841.89] /Contents 4 0 R "
            b"/Resources << /Font << /F1 5 0 R >> "
            b"/Properties << /MC_WALL 6 0 R /MC_CURTAIN 7 0 R /MC_ROAD 8 0 R /MC_PLOT 9 0 R /MC_GREEN 10 0 R /MC_TEXT 11 0 R >> >> >>",
        ),
        (
            4,
            f"<< /Length {len(compressed_stream)} /Filter /FlateDecode >>\nstream\n".encode("ascii")
            + compressed_stream
            + b"\nendstream",
        ),
        (5, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
        (6, b"<< /Type /OCG /Name (A-WALL) >>"),
        (7, b"<< /Type /OCG /Name (A-CURTAIN) >>"),
        (8, b"<< /Type /OCG /Name (A-ROAD) >>"),
        (9, b"<< /Type /OCG /Name (A-PLOT) >>"),
        (10, b"<< /Type /OCG /Name (A-GREEN) >>"),
        (11, b"<< /Type /OCG /Name (A-TEXT) >>"),
    ]

    buf = bytearray(b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n")
    offsets = {0: 0}
    for num, body in objects:
        offsets[num] = len(buf)
        buf.extend(f"{num} 0 obj\n".encode("ascii"))
        buf.extend(body)
        buf.extend(b"\nendobj\n")

    xref_pos = len(buf)
    total = len(objects) + 1
    buf.extend(f"xref\n0 {total}\n".encode("ascii"))
    buf.extend(b"0000000000 65535 f \n")
    for num in range(1, total):
        buf.extend(f"{offsets[num]:010d} 00000 n \n".encode("ascii"))

    buf.extend(
        f"trailer\n<< /Size {total} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(buf)


if __name__ == "__main__":
    OUT_PATH.write_bytes(build_pdf_bytes())
    print(f"Wrote {OUT_PATH} ({OUT_PATH.stat().st_size} bytes)")
