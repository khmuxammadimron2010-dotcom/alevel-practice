#!/usr/bin/env python
"""
Biology 9700 Paper 4 (A level) "bio p4" folder -> pictures of each question and of its official mark scheme, ready for the same
marks step and import as Paper 2 (scripts/make_written_pack.py buildall, scripts/import-written-packs.mjs --level A2).

These PDFs are page scans with a small invisible text label "Q3." at the start of each question (no paper code), and every topic comes as
<topic>_qp.pdf (questions) + <topic>_ms.pdf (mark scheme) with the SAME number of labels: question N matches mark scheme N.
A question runs from its label down to the next label (over as many pages as needed).

  python scripts\\make_p4_pack.py --folder "C:\\Users\\<you>\\Downloads\\bio p4" --out "C:\\Users\\<you>\\bio-p4" --first-chapter 11
Output per topic: <out>\\NN-<topic>\\{topic.txt, manifest.json, marks.json (empty), images\\q-NNNN.png, ms-NNNN.png, report.txt}
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_picture_mcq_pack as mp  # noqa: E402

pymupdf = mp.pymupdf
LABEL = re.compile(r"^\s*Q(\d{1,3})\.?\s*$")
TOP_MARGIN = 28.0  # page top whitespace left out of a continuation
BOTTOM_MARGIN = 52.0  # the printed page number at the foot of each page is left out


def find_q_labels(doc) -> list[tuple[int, int, float]]:
    """[(question number, page index, y)] in reading order."""
    out = []
    for pno, page in enumerate(doc):
        for text, bbox in mp.text_lines(page):
            m = LABEL.match(text)
            if m:
                out.append((int(m.group(1)), pno, bbox[1]))
    out.sort(key=lambda t: (t[1], t[2]))
    return out


_INK = re.compile(rb"[\x00-\xd6]")
_DEL = bytes(range(215, 256))


def tidy(pix):
    """Scan pages leave big empty bands, a printed page number in the middle and the visible 'Q3.' label: take the label and page
    numbers out and shrink every long empty band, so a question reads as one compact picture. Plain Python on the pixel bytes (rows are
    only ever blanked or removed; no extra package needed)."""
    h, w, n, stride = pix.height, pix.width, pix.n, pix.stride
    data = pix.samples
    rows = [bytes(data[y * stride : (y + 1) * stride]) for y in range(h)]
    ink = [len(r.translate(None, _DEL)) for r in rows]  # bytes darker than the paper, per row
    thr = 0.002 * w * n
    blank = [c < thr for c in ink]
    islands, y = [], 0
    while y < h:
        if blank[y]:
            y += 1
            continue
        y0 = y
        while y < h and not blank[y]:
            y += 1
        islands.append((y0, y))
    white = b"\xff" * stride
    for k, (y0, y1) in enumerate(islands):
        xs0, xs1 = w, 0
        for r in rows[y0:y1]:
            m = _INK.search(r)
            if m:
                last = len(r) - _INK.search(r[::-1]).start()
                xs0, xs1 = min(xs0, m.start() // n), max(xs1, last // n)
        if xs1 <= xs0:
            continue
        small = (y1 - y0) <= 34 and (xs1 - xs0) <= 0.12 * w and max(ink[y0:y1]) < 0.04 * w * n
        above = (y0 - islands[k - 1][1]) if k > 0 else y0 + 999
        below = (islands[k + 1][0] - y1) if k + 1 < len(islands) else (h - y1) + 999
        centred = abs((xs0 + xs1) / 2 - w / 2) < 0.12 * w
        is_label = k == 0 and small and xs0 < 0.3 * w  # the 'Q3.' label at the very top left
        is_number = small and centred and above >= 40 and below >= 40  # a lone centred page number
        if is_label or is_number:
            for yy in range(max(0, y0 - 1), min(h, y1 + 1)):
                rows[yy] = white
                ink[yy] = 0
                blank[yy] = True
    keep, run = [], 0
    for y in range(h):
        if blank[y]:
            run += 1
            if run <= 22:
                keep.append(y)
        else:
            run = 0
            keep.append(y)
    first = next((i for i, y in enumerate(keep) if not blank[y]), 0)
    sel = keep[max(0, first - 8) :]
    while sel and blank[sel[-1]]:
        sel.pop()
    if not sel:
        return pix
    sel += [sel[-1]] * 6
    out = b"".join(rows[y] for y in sel)
    return pymupdf.Pixmap(pix.colorspace, w, len(sel), out, False)


def cut(pdf: Path, max_width: int, problems: list[str]) -> dict[int, bytes]:
    out: dict[int, bytes] = {}
    with pymupdf.open(pdf) as doc:
        overlays = mp.find_overlay_xrefs(doc)
        for page in doc:
            for xref in overlays & {img[0] for img in page.get_images(full=True)}:
                page.delete_image(xref)
        labels = find_q_labels(doc)
        numbers = [n for n, _p, _y in labels]
        if len(set(numbers)) != len(numbers):
            problems.append(f"{pdf.name}: a question number appears twice ({sorted({n for n in numbers if numbers.count(n) > 1})[:5]}); those are left out")
        for i, (n, pno, y) in enumerate(labels):
            if numbers.count(n) > 1:
                continue
            page_h, page_w = doc[pno].rect.height, doc[pno].rect.width
            if i + 1 < len(labels):
                n2, p2, y2 = labels[i + 1]
            else:
                p2, y2 = len(doc) - 1, doc[-1].rect.height
            segs = []
            for pg in range(pno, p2 + 1):
                top = max(0.0, y - 6) if pg == pno else TOP_MARGIN
                bottom = (y2 - 6) if (pg == p2 and i + 1 < len(labels)) else page_h - BOTTOM_MARGIN
                if bottom - top > 12:
                    segs.append(mp.Segment(pg, (0.0, top, page_w, bottom)))
            if not segs:
                problems.append(f"{pdf.name}: question {n}: nothing to cut")
                continue
            q = mp.Question(mp.Label(n, "p4", n, pno, y, y), segs)
            pix = mp.render_question(doc, q, max_width, 3.0)
            out[n] = tidy(pix).tobytes("png")
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--folder", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--first-chapter", type=int, default=11)
    ap.add_argument("--max-width", type=int, default=1000)
    ap.add_argument("--only", default="", help="only topics whose name contains this text")
    args = ap.parse_args()
    try:
        args.out.resolve().relative_to(mp.PROJECT_ROOT)
        print("Refusing to write inside the project folder.", file=sys.stderr)
        return 2
    except ValueError:
        pass
    pairs: dict[str, dict[str, Path]] = {}
    for f in sorted(args.folder.glob("*.pdf")):
        m = re.match(r"^(.+?)[_\- ]+(qp|ms)(?: \(\d+\))?\.pdf$", f.name)
        if m and "(1)" not in f.name:
            pairs.setdefault(re.sub(r"[_\-]+", " ", m.group(1)).strip().lower().replace("inheritence", "inheritance"), {})[m.group(2)] = f
    chapter = args.first_chapter
    for key in sorted(pairs):
        if args.only and args.only not in key:
            continue
        kinds = pairs[key]
        if set(kinds) != {"qp", "ms"}:
            print(f"SKIPPED {key}: needs both a _qp and a _ms file")
            continue
        topic = re.sub(r"\s+", " ", key).capitalize()
        problems: list[str] = []
        qs = cut(kinds["qp"], args.max_width, problems)
        ms = cut(kinds["ms"], args.max_width, problems)
        folder = args.out / f"{chapter:02d}-{mp.slug(topic)}"
        (folder / "images").mkdir(parents=True, exist_ok=True)
        (folder / "topic.txt").write_text(f"{chapter} {topic}", encoding="utf-8")
        manifest = []
        for n in sorted(qs):
            if n not in ms:
                problems.append(f"question {n}: no mark scheme with this number; left out")
                continue
            (folder / "images" / f"q-{n:04d}.png").write_bytes(qs[n])
            (folder / "images" / f"ms-{n:04d}.png").write_bytes(ms[n])
            manifest.append({"serial": n, "paper": "p4", "question_number": n, "src": f"Paper 4 · Question {n}", "q_file": f"images/q-{n:04d}.png", "ms_file": f"images/ms-{n:04d}.png"})
        extra = sorted(set(ms) - set(qs))
        if extra:
            problems.append(f"mark schemes without a question: {extra}")
        (folder / "manifest.json").write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding="utf-8")
        marks = folder / "marks.json"
        if not marks.exists():
            marks.write_text(json.dumps({str(m["serial"]): None for m in manifest}, indent=1), encoding="utf-8")
        (folder / "report.txt").write_text(f"questions cut: {len(manifest)}\n" + "\n".join(f" - {p}" for p in problems) + "\n", encoding="utf-8")
        print(f"{chapter} {topic}: {len(manifest)} questions ({len(qs)} q / {len(ms)} ms), {len(problems)} problems")
        for p in problems[:5]:
            print("   -", p)
        chapter += 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
