#!/usr/bin/env python3
"""
Clean-room generator for specification-compliant AutoCAD AC1015 (R2000+) DXF engineering test drawings
and a minimal synthetic DWG AC1032 binary header test fixture.
All generated fixtures are authored originally for CAD Studio testing and carry zero third-party copyright restrictions.
"""
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent


class DxfBuilder:
    def __init__(self, insunits: int = 4):
        self.insunits = insunits
        self._handle = 0x100
        self.layers = [
            ("0", 7, 0),
            ("A-WALL", 7, 0),
            ("A-DOOR", 40, 0),
            ("A-WIND", 131, 0),
            ("A-ROOM", 140, 0),
            ("E-CCTV", 3, 0),
            ("E-FIRE", 1, 0),
            ("E-ACCESS", 191, 0),
            ("M-PIPE", 4, 0),
            ("A-TEXT", 2, 0),
            ("A-DIMS", 50, 0),
            ("A-TABLE", 8, 0),
        ]
        self.blocks = []  # list of (name, record_handle, begin_handle, end_handle, entity_lines)
        self.entities = []

    def h(self) -> str:
        self._handle += 1
        return f"{self._handle:X}"

    def add_block(self, name: str, builder_fn):
        rec_h = self.h()
        beg_h = self.h()
        end_h = self.h()
        sub = []
        builder_fn(sub, rec_h)
        self.blocks.append((name, rec_h, beg_h, end_h, sub))

    def line(self, target: list, owner: str, layer: str, x1: float, y1: float, x2: float, y2: float):
        target.extend([
            "0", "LINE",
            "5", self.h(),
            "330", owner,
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbLine",
            "10", f"{x1:.2f}", "20", f"{y1:.2f}", "30", "0.0",
            "11", f"{x2:.2f}", "21", f"{y2:.2f}", "31", "0.0",
        ])

    def circle(self, target: list, owner: str, layer: str, cx: float, cy: float, r: float):
        target.extend([
            "0", "CIRCLE",
            "5", self.h(),
            "330", owner,
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbCircle",
            "10", f"{cx:.2f}", "20", f"{cy:.2f}", "30", "0.0",
            "40", f"{r:.2f}",
        ])

    def arc(self, target: list, owner: str, layer: str, cx: float, cy: float, r: float, a1: float, a2: float):
        target.extend([
            "0", "ARC",
            "5", self.h(),
            "330", owner,
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbCircle",
            "10", f"{cx:.2f}", "20", f"{cy:.2f}", "30", "0.0",
            "40", f"{r:.2f}",
            "100", "AcDbArc",
            "50", f"{a1:.2f}", "51", f"{a2:.2f}",
        ])

    def lwpolyline(self, target: list, owner: str, layer: str, pts: list, closed: bool = True):
        target.extend([
            "0", "LWPOLYLINE",
            "5", self.h(),
            "330", owner,
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbPolyline",
            "90", str(len(pts)),
            "70", "1" if closed else "0",
            "43", "0.0",
        ])
        for x, y in pts:
            target.extend(["10", f"{x:.2f}", "20", f"{y:.2f}"])

    def text(self, target: list, owner: str, layer: str, x: float, y: float, height: float, content: str):
        target.extend([
            "0", "TEXT",
            "5", self.h(),
            "330", owner,
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbText",
            "10", f"{x:.2f}", "20", f"{y:.2f}", "30", "0.0",
            "40", f"{height:.2f}",
            "1", content,
            "7", "STANDARD",
            "100", "AcDbText",
        ])

    def insert(self, layer: str, block_name: str, x: float, y: float, rot: float = 0.0, sx: float = 1.0, sy: float = 1.0, attrs: dict | None = None):
        ins_h = self.h()
        has_attrs = bool(attrs)
        self.entities.extend([
            "0", "INSERT",
            "5", ins_h,
            "330", "1F",
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbBlockReference",
        ])
        if has_attrs:
            self.entities.extend(["66", "1"])
        self.entities.extend([
            "2", block_name,
            "10", f"{x:.2f}", "20", f"{y:.2f}", "30", "0.0",
            "41", f"{sx:.2f}", "42", f"{sy:.2f}", "43", "1.0",
            "50", f"{rot:.2f}",
        ])
        if has_attrs:
            for idx, (tag, val) in enumerate(attrs.items()):
                self.entities.extend([
                    "0", "ATTRIB",
                    "5", self.h(),
                    "330", ins_h,
                    "100", "AcDbEntity",
                    "8", layer,
                    "100", "AcDbText",
                    "10", f"{x + 120:.2f}", "20", f"{y - idx * 220:.2f}", "30", "0.0",
                    "40", "180.0",
                    "1", str(val),
                    "7", "STANDARD",
                    "100", "AcDbAttribute",
                    "2", str(tag),
                    "70", "0",
                ])
            self.entities.extend([
                "0", "SEQEND",
                "5", self.h(),
                "330", ins_h,
                "100", "AcDbEntity",
                "8", layer,
            ])

    def linear_dim(self, layer: str, x1: float, y1: float, x2: float, y2: float, dim_x: float, dim_y: float, angle: float, text_val: str):
        self.entities.extend([
            "0", "DIMENSION",
            "5", self.h(),
            "330", "1F",
            "100", "AcDbEntity",
            "8", layer,
            "100", "AcDbDimension",
            "10", f"{dim_x:.2f}", "20", f"{dim_y:.2f}", "30", "0.0",
            "11", f"{(x1 + x2) / 2:.2f}", "21", f"{dim_y:.2f}", "31", "0.0",
            "70", "32",
            "1", text_val,
            "3", "STANDARD",
            "100", "AcDbAlignedDimension",
            "13", f"{x1:.2f}", "23", f"{y1:.2f}", "33", "0.0",
            "14", f"{x2:.2f}", "24", f"{y2:.2f}", "34", "0.0",
            "50", f"{angle:.2f}",
            "100", "AcDbRotatedDimension",
        ])

    def register_standard_blocks(self):
        def build_cam_bullet(sub, owner):
            self.lwpolyline(sub, owner, "0", [(-240, -140), (160, -140), (160, 140), (-240, 140)], True)
            self.lwpolyline(sub, owner, "0", [(160, -90), (300, -160), (300, 160), (160, 90)], True)
            self.circle(sub, owner, "0", 0, 0, 55)

        def build_cam_dome(sub, owner):
            self.circle(sub, owner, "0", 0, 0, 220)
            self.circle(sub, owner, "0", 0, 0, 110)
            self.line(sub, owner, "0", -220, 0, 220, 0)
            self.line(sub, owner, "0", 0, -220, 0, 220)

        def build_fire_hydrant(sub, owner):
            self.lwpolyline(sub, owner, "0", [(-320, -200), (320, -200), (320, 200), (-320, 200)], True)
            self.line(sub, owner, "0", -320, -200, 320, 200)
            self.circle(sub, owner, "0", 0, 0, 90)

        def build_access_reader(sub, owner):
            self.lwpolyline(sub, owner, "0", [(-150, -150), (150, -150), (150, 150), (-150, 150)], True)
            self.circle(sub, owner, "0", 0, 30, 45)

        def build_door_single(sub, owner):
            self.line(sub, owner, "0", 0, 0, 0, 900)
            self.arc(sub, owner, "0", 0, 0, 900, 0, 90)

        self.add_block("CAM_BULLET", build_cam_bullet)
        self.add_block("CAM_DOME", build_cam_dome)
        self.add_block("FIRE_HYDRANT", build_fire_hydrant)
        self.add_block("ACCESS_READER", build_access_reader)
        self.add_block("DOOR_SINGLE", build_door_single)

    def serialize(self) -> str:
        out = [
            "0", "SECTION",
            "2", "HEADER",
            "9", "$ACADVER", "1", "AC1015",
            "9", "$DWGCODEPAGE", "3", "UTF-8",
            "9", "$INSUNITS", "70", str(self.insunits),
            "9", "$HANDSEED", "5", "FFFF",
            "9", "$EXTMIN", "10", "-2000.0", "20", "-4000.0", "30", "0.0",
            "9", "$EXTMAX", "10", "39000.0", "20", "17500.0", "30", "0.0",
            "9", "$TILEMODE", "70", "1",
            "0", "ENDSEC",
            "0", "SECTION",
            "2", "TABLES",
            "0", "TABLE", "2", "LTYPE", "70", "1",
            "0", "LTYPE", "2", "CONTINUOUS", "70", "0", "3", "Solid line", "72", "65", "73", "0", "40", "0.0",
            "0", "ENDTAB",
            "0", "TABLE", "2", "LAYER", "70", str(len(self.layers)),
        ]
        for lname, color, flags in self.layers:
            out.extend([
                "0", "LAYER", "2", lname, "70", str(flags), "62", str(color), "6", "CONTINUOUS", "370", "-1"
            ])
        out.extend([
            "0", "ENDTAB",
            "0", "TABLE", "2", "STYLE", "70", "1",
            "0", "STYLE", "2", "STANDARD", "70", "0", "40", "0.0", "41", "1.0", "50", "0.0", "71", "0", "42", "250.0", "3", "txt", "4", "",
            "0", "ENDTAB",
            "0", "TABLE", "2", "DIMSTYLE", "70", "1",
            "0", "DIMSTYLE", "2", "STANDARD", "70", "0", "40", "1.0", "140", "280.0", "41", "180.0",
            "0", "ENDTAB",
            "0", "TABLE", "2", "BLOCK_RECORD", "70", str(2 + len(self.blocks)),
            "0", "BLOCK_RECORD", "5", "1F", "330", "1", "100", "AcDbSymbolTableRecord", "100", "AcDbBlockTableRecord", "2", "*Model_Space", "340", "E1", "70", "0", "280", "1", "281", "0",
            "0", "BLOCK_RECORD", "5", "21", "330", "1", "100", "AcDbSymbolTableRecord", "100", "AcDbBlockTableRecord", "2", "*Paper_Space", "340", "E2", "70", "0", "280", "1", "281", "0",
        ])
        for name, rec_h, _, _, _ in self.blocks:
            out.extend([
                "0", "BLOCK_RECORD", "5", rec_h, "330", "1", "100", "AcDbSymbolTableRecord", "100", "AcDbBlockTableRecord", "2", name, "70", "0", "280", "1", "281", "0"
            ])
        out.extend([
            "0", "ENDTAB",
            "0", "ENDSEC",
            "0", "SECTION",
            "2", "BLOCKS",
            "0", "BLOCK", "5", "A1", "330", "1F", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockBegin", "2", "*Model_Space", "70", "0", "10", "0.0", "20", "0.0", "30", "0.0", "3", "*Model_Space", "1", "",
            "0", "ENDBLK", "5", "A1E", "330", "1F", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockEnd",
            "0", "BLOCK", "5", "A2", "330", "21", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockBegin", "2", "*Paper_Space", "70", "0", "10", "0.0", "20", "0.0", "30", "0.0", "3", "*Paper_Space", "1", "",
            "0", "ENDBLK", "5", "A2E", "330", "21", "100", "AcDbEntity", "8", "0", "100", "AcDbBlockEnd",
        ])
        for name, rec_h, beg_h, end_h, sub in self.blocks:
            out.extend([
                "0", "BLOCK", "5", beg_h, "330", rec_h, "100", "AcDbEntity", "8", "0", "100", "AcDbBlockBegin",
                "2", name, "70", "0", "10", "0.0", "20", "0.0", "30", "0.0", "3", name, "1", "",
            ])
            out.extend(sub)
            out.extend([
                "0", "ENDBLK", "5", end_h, "330", rec_h, "100", "AcDbEntity", "8", "0", "100", "AcDbBlockEnd",
            ])
        out.extend([
            "0", "ENDSEC",
            "0", "SECTION",
            "2", "ENTITIES",
        ])
        out.extend(self.entities)
        out.extend([
            "0", "ENDSEC",
            "0", "SECTION",
            "2", "OBJECTS",
            "0", "DICTIONARY", "5", "C", "330", "0", "100", "AcDbDictionary", "281", "1", "3", "ACAD_LAYOUT", "350", "D",
            "0", "DICTIONARY", "5", "D", "102", "{ACAD_REACTORS", "330", "C", "102", "}", "330", "C", "100", "AcDbDictionary", "281", "1", "3", "Model", "350", "E1", "3", "Layout1", "350", "E2",
            "0", "LAYOUT", "5", "E1", "102", "{ACAD_REACTORS", "330", "D", "102", "}", "330", "D", "100", "AcDbPlotSettings", "1", "", "2", "none_device", "4", "ISO_A3_(420.00_x_297.00_MM)", "6", "",
            "40", "0.0", "41", "0.0", "42", "0.0", "43", "0.0", "44", "420.0", "45", "297.0", "46", "0.0", "47", "0.0", "48", "0.0", "49", "0.0",
            "140", "0.0", "141", "0.0", "142", "1.0", "143", "1.0", "70", "0", "72", "1", "73", "1", "74", "5", "7", "", "75", "16", "147", "1.0", "148", "0.0", "149", "0.0",
            "100", "AcDbLayout", "1", "Model", "70", "1", "71", "0", "10", "0.0", "20", "0.0", "11", "36000.0", "21", "14400.0",
            "12", "0.0", "22", "0.0", "32", "0.0", "14", "0.0", "24", "0.0", "34", "0.0", "15", "36000.0", "25", "14400.0", "35", "0.0",
            "146", "0.0", "13", "0.0", "23", "0.0", "33", "0.0", "16", "1.0", "26", "0.0", "36", "0.0", "17", "0.0", "27", "1.0", "37", "0.0", "76", "0", "330", "1F",
            "0", "LAYOUT", "5", "E2", "102", "{ACAD_REACTORS", "330", "D", "102", "}", "330", "D", "100", "AcDbPlotSettings", "1", "", "2", "none_device", "4", "ISO_A3_(420.00_x_297.00_MM)", "6", "",
            "40", "0.0", "41", "0.0", "42", "0.0", "43", "0.0", "44", "420.0", "45", "297.0", "46", "0.0", "47", "0.0", "48", "0.0", "49", "0.0",
            "140", "0.0", "141", "0.0", "142", "1.0", "143", "1.0", "70", "688", "72", "1", "73", "1", "74", "5", "7", "", "75", "16", "147", "1.0", "148", "0.0", "149", "0.0",
            "100", "AcDbLayout", "1", "Layout1", "70", "1", "71", "1", "10", "0.0", "20", "0.0", "11", "420.0", "21", "297.0",
            "12", "0.0", "22", "0.0", "32", "0.0", "14", "0.0", "24", "0.0", "34", "0.0", "15", "420.0", "25", "297.0", "35", "0.0",
            "146", "0.0", "13", "0.0", "23", "0.0", "33", "0.0", "16", "1.0", "26", "0.0", "36", "0.0", "17", "0.0", "27", "1.0", "37", "0.0", "76", "0", "330", "21",
            "0", "ENDSEC",
            "0", "EOF",
        ])
        return "\n".join(out) + "\n"


def build_floor1(revision: int = 1) -> str:
    b = DxfBuilder(insunits=4)
    b.register_standard_blocks()

    # Outer building walls (36000 x 14400 mm, 240mm wall thickness)
    b.lwpolyline(b.entities, "1F", "A-WALL", [(0, 0), (36000, 0), (36000, 14400), (0, 14400)], True)
    b.lwpolyline(b.entities, "1F", "A-WALL", [(240, 240), (35760, 240), (35760, 14160), (240, 14160)], True)
    # Corridor horizontal walls y=5600 and y=8800
    b.line(b.entities, "1F", "A-WALL", 240, 5600, 35760, 5600)
    b.line(b.entities, "1F", "A-WALL", 240, 8800, 35760, 8800)
    # Bay vertical partition walls at x=7200, 14400, 21600, 28800
    for x in (7200, 14400, 21600, 28800):
        b.line(b.entities, "1F", "A-WALL", x, 240, x, 5600)
        b.line(b.entities, "1F", "A-WALL", x, 8800, x, 14160)
    if revision == 2:
        # Revision 2 adds an internal partition wall in east wing
        b.line(b.entities, "1F", "A-WALL", 32400, 8800, 32400, 14160)

    # Windows along south & north exterior walls
    for idx in range(5):
        wx = idx * 7200 + 1800
        b.lwpolyline(b.entities, "1F", "A-WIND", [(wx, -40), (wx + 3600, -40), (wx + 3600, 280), (wx, 280)], True)
        b.lwpolyline(b.entities, "1F", "A-WIND", [(wx, 14120), (wx + 3600, 14120), (wx + 3600, 14440), (wx, 14440)], True)

    # Doors along corridor
    for idx in range(5):
        dx = idx * 7200 + 1200
        b.insert("A-DOOR", "DOOR_SINGLE", dx, 5600, 0.0, 1.0, 1.0)
        b.insert("A-DOOR", "DOOR_SINGLE", dx, 8800, 0.0, 1.0, 1.0)

    # Room boundaries on A-ROOM (5 closed + 1 unclosed in V1, closed in V2)
    rooms = [
        ("R-101", "开放办公区", [(240, 240), (7200, 240), (7200, 5600), (240, 5600)], True),
        ("R-102", "会议室 01", [(7200, 240), (14400, 240), (14400, 5600), (7200, 5600)], True),
        ("R-103", "安防控制室", [(14400, 240), (21600, 240), (21600, 5600), (14400, 5600)], True),
        ("R-104", "弱电机房", [(21600, 240), (28800, 240), (28800, 5600), (21600, 5600)], True),
        ("R-105", "公共走廊", [(240, 5600), (35760, 5600), (35760, 8800), (240, 8800)], True),
        ("R-106", "资料库房", [(28800, 8800), (35760, 8800), (35760, 14160), (28800, 14160)], revision == 2),
    ]
    for rcode, rname, rpts, is_closed in rooms:
        b.lwpolyline(b.entities, "1F", "A-ROOM", rpts, is_closed)
        cx = sum(p[0] for p in rpts) / len(rpts) - 900
        cy = sum(p[1] for p in rpts) / len(rpts)
        b.text(b.entities, "1F", "A-TEXT", cx, cy + 250, 340, rname)
        b.text(b.entities, "1F", "A-TEXT", cx, cy - 280, 240, rcode)

    # CCTV cameras on E-CCTV + nearby code labels on A-TEXT
    cctv_v1 = [
        ("CAM_BULLET", 1800, 4600, 0, "CCTV-001"),
        ("CAM_DOME", 10800, 4600, 90, "CCTV-002"),
        ("CAM_BULLET", 18000, 4600, 0, "CCTV-003"),
        ("CAM_DOME", 25200, 4600, 180, "CCTV-004"),
        ("CAM_BULLET", 32400, 4600, 180, "CCTV-004"),  # Intentional duplicate code in V1 for review testing!
        ("CAM_DOME", 18000, 7200, 0, "CCTV-006"),
        ("CAM_BULLET", 4200, 12800, 0, ""),           # Intentional missing nearby code in V1 for review testing!
    ]
    cctv_v2 = [
        ("CAM_BULLET", 1800, 4600, 0, "CCTV-001"),
        ("CAM_DOME", 12000, 4600, 90, "CCTV-002"),    # Moved +1200 mm east
        ("CAM_BULLET", 18000, 4600, 0, "CCTV-003"),
        ("CAM_DOME", 25200, 4600, 180, "CCTV-004"),
        # 5th camera removed in V2
        ("CAM_DOME", 18000, 7200, 0, "CCTV-006"),
        ("CAM_BULLET", 4200, 12800, 0, "CCTV-007"),
        ("CAM_DOME", 30500, 7200, 0, "CCTV-009"),     # Added in V2
    ]
    for blk, cx, cy, rot, label in (cctv_v1 if revision == 1 else cctv_v2):
        attrs = {"DEV_TYPE": "球机" if "DOME" in blk else "枪机"}
        if label:
            attrs["TAG"] = label
        b.insert("E-CCTV", blk, cx, cy, rot, 1.0, 1.0, attrs)
        if label:
            b.text(b.entities, "1F", "A-TEXT", cx + 380, cy + 320, 220, label)

    # Fire hydrants & Access readers
    for idx, fx in enumerate((2200, 16200, 33800), start=1):
        code = f"FIRE-00{idx}"
        b.insert("E-FIRE", "FIRE_HYDRANT", fx, 7200, 0, 1.0, 1.0, {"TAG": code})
        b.text(b.entities, "1F", "A-TEXT", fx + 360, 7560, 200, code)

    for idx, ax in enumerate((7500, 21900), start=1):
        code = f"ACS-00{idx}"
        b.insert("E-ACCESS", "ACCESS_READER", ax, 5950, 90, 1.0, 1.0, {"TAG": code})
        b.text(b.entities, "1F", "A-TEXT", ax + 260, 6180, 190, code)

    # MEP Pipe network on M-PIPE (with 1 intentional 350mm gap at x=24000..24350)
    pipes = [
        (1500, 6800, 12000, 6800),
        (12000, 6800, 24000, 6800),
        (24350, 6800, 34500, 6800),  # 350mm gap from 24000 -> 24350
        (12000, 6800, 12000, 2400),
        (24000, 6800, 24000, 11800),
    ]
    for x1, y1, x2, y2 in pipes:
        b.line(b.entities, "1F", "M-PIPE", x1, y1, x2, y2)

    # Linear Dimensions on A-DIMS
    for idx in range(5):
        sx = idx * 7200
        b.linear_dim("A-DIMS", sx, 14400, sx + 7200, 14400, sx + 3600, 15400, 0.0, "7200")
    b.linear_dim("A-DIMS", 0, 0, 36000, 0, 18000, -1100, 0.0, "36000")
    b.linear_dim("A-DIMS", 0, 0, 0, 14400, -1100, 7200, 90.0, "14400")

    # Equipment schedule table on A-TABLE (y = -3600..-1800)
    tx, ty = 22000, -1700
    rows = [
        ("序号", "设备名称", "型号代号", "数量", "单位"),
        ("1", "枪式摄像机", "CAM-BULLET", "4", "台"),
        ("2", "球式摄像机", "CAM-DOME", "3" if revision == 1 else "4", "台"),
        ("3", "室内消火栓", "FIRE-HYD", "3", "套"),
        ("4", "门禁读卡器", "ACS-RDR", "2", "台"),
    ]
    col_w = [1200, 3400, 3200, 1400, 1400]
    total_w = sum(col_w)
    row_h = 420
    for r_idx in range(len(rows) + 1):
        ry = ty - r_idx * row_h
        b.line(b.entities, "1F", "A-TABLE", tx, ry, tx + total_w, ry)
    cx_acc = tx
    b.line(b.entities, "1F", "A-TABLE", cx_acc, ty, cx_acc, ty - len(rows) * row_h)
    for w in col_w:
        cx_acc += w
        b.line(b.entities, "1F", "A-TABLE", cx_acc, ty, cx_acc, ty - len(rows) * row_h)
    for r_idx, r_vals in enumerate(rows):
        ry = ty - (r_idx + 1) * row_h + 110
        cx_acc = tx + 140
        for c_idx, val in enumerate(r_vals):
            b.text(b.entities, "1F", "A-TABLE", cx_acc, ry, 180, val)
            cx_acc += col_w[c_idx]

    # Title block text
    b.text(b.entities, "1F", "A-TEXT", 0, -2400, 460, f"智慧园区办公楼一层安防与机电平面图 (V{revision})")
    b.text(b.entities, "1F", "A-TEXT", 0, -3000, 240, "比例 1:100  单位: mm  坐标系: 局部工程坐标")
    return b.serialize()


def build_floor2() -> str:
    b = DxfBuilder(insunits=4)
    b.register_standard_blocks()
    b.lwpolyline(b.entities, "1F", "A-WALL", [(0, 0), (36000, 0), (36000, 14400), (0, 14400)], True)
    b.lwpolyline(b.entities, "1F", "A-WALL", [(240, 240), (35760, 240), (35760, 14160), (240, 14160)], True)
    b.line(b.entities, "1F", "A-WALL", 240, 6000, 35760, 6000)
    b.line(b.entities, "1F", "A-WALL", 240, 8400, 35760, 8400)
    b.line(b.entities, "1F", "A-WALL", 18000, 240, 18000, 6000)
    b.line(b.entities, "1F", "A-WALL", 18000, 8400, 18000, 14160)

    rooms = [
        ("R-201", "二层研发办公区 A", [(240, 240), (18000, 240), (18000, 6000), (240, 6000)]),
        ("R-202", "二层研发办公区 B", [(18000, 240), (35760, 240), (35760, 6000), (18000, 6000)]),
        ("R-203", "二层公共走廊", [(240, 6000), (35760, 6000), (35760, 8400), (240, 8400)]),
        ("R-204", "二层大会议室", [(240, 8400), (18000, 8400), (18000, 14160), (240, 14160)]),
        ("R-205", "二层档案与设备室", [(18000, 8400), (35760, 8400), (35760, 14160), (18000, 14160)]),
    ]
    for code, name, pts in rooms:
        b.lwpolyline(b.entities, "1F", "A-ROOM", pts, True)
        cx = sum(p[0] for p in pts) / 4 - 1100
        cy = sum(p[1] for p in pts) / 4
        b.text(b.entities, "1F", "A-TEXT", cx, cy + 220, 320, name)
        b.text(b.entities, "1F", "A-TEXT", cx, cy - 260, 220, code)

    for idx, (blk, cx, cy) in enumerate([
        ("CAM_DOME", 4500, 5200),
        ("CAM_BULLET", 22500, 5200),
        ("CAM_DOME", 18000, 7200),
        ("CAM_BULLET", 9000, 12800),
    ], start=1):
        code = f"CCTV-20{idx}"
        b.insert("E-CCTV", blk, cx, cy, 0, 1.0, 1.0, {"TAG": code})
        b.text(b.entities, "1F", "A-TEXT", cx + 350, cy + 300, 220, code)

    b.insert("E-FIRE", "FIRE_HYDRANT", 3000, 7200, 0, 1.0, 1.0, {"TAG": "FIRE-201"})
    b.text(b.entities, "1F", "A-TEXT", 3350, 7520, 200, "FIRE-201")
    b.line(b.entities, "1F", "M-PIPE", 2000, 7000, 34000, 7000)
    b.linear_dim("A-DIMS", 0, 0, 36000, 0, 18000, -1000, 0.0, "36000")
    b.text(b.entities, "1F", "A-TEXT", 0, -2200, 440, "智慧园区办公楼二层安防与机电平面图 (F02)")
    return b.serialize()


def main():
    (OUT_DIR / "campus_security_f1_v1.dxf").write_text(build_floor1(1), encoding="utf-8")
    (OUT_DIR / "campus_security_f1_v2.dxf").write_text(build_floor1(2), encoding="utf-8")
    (OUT_DIR / "office_f2_mep.dxf").write_text(build_floor2(), encoding="utf-8")
    # Minimal synthetic DWG AC1032 (AutoCAD 2018+) binary header fixture (128 bytes, zero external IP)
    dwg_bytes = b"AC1032" + bytes([0x00, 0x00, 0x00, 0x00, 0x00, 0x01]) + bytes(116)
    (OUT_DIR / "sample_header_ac1032.dwg").write_bytes(dwg_bytes)
    print("Generated fixtures successfully.")


if __name__ == "__main__":
    main()
