#!/usr/bin/env python3
"""
Optional MIT-licensed external CLI bridge script for CAD_DWG_CONVERTER_CMD.
Requires user-installed MIT packages: `pip install "ezdwg[dxf]"` (or `pip install ezdwg ezdxf`)
  - ezdwg (https://github.com/monozukuri-ai/ezdwg, MIT License)
  - ezdxf (https://github.com/mozman/ezdxf, MIT License)
Note: Recent ezdwg releases also provide a direct CLI:
  ezdwg convert {input} {output}
Usage:
  python3 ezdwg_to_dxf.py <input.dwg> <output.dxf>
"""
import sys


def main() -> int:
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: ezdwg_to_dxf.py <input.dwg> <output.dxf>\n")
        return 2
    in_dwg, out_dxf = sys.argv[1], sys.argv[2]
    try:
        import ezdwg  # type: ignore
    except ImportError:
        sys.stderr.write('Missing MIT dependency "ezdwg". Install via: pip install "ezdwg[dxf]"\n')
        return 3

    if hasattr(ezdwg, "to_dxf"):
        ezdwg.to_dxf(in_dwg, out_dxf)
        return 0

    reader = getattr(ezdwg, "read", None) or getattr(ezdwg, "readfile", None)
    if callable(reader):
        doc = reader(in_dwg)
        if hasattr(doc, "export_dxf"):
            doc.export_dxf(out_dxf)
            return 0
        if hasattr(doc, "saveas"):
            doc.saveas(out_dxf)
            return 0

    sys.stderr.write("Installed ezdwg version does not expose to_dxf() or Document.export_dxf().\n")
    return 4


if __name__ == "__main__":
    raise SystemExit(main())
