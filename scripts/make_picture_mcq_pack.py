#!/usr/bin/env python
"""
Make a "picture multiple choice" pack from a Cambridge topical PDF (pilot: Biology 9700 Paper 1).

WHAT IT DOES (runs on Windows, plain Python, nothing is uploaded anywhere):
  1. Opens the topical PDF. Every question page is a PICTURE with a small text label above it, like
        "461. 9700_s20_qp_11"   "Q: 12"
  2. Finds each label from the PDF's TEXT POSITIONS, and cuts the question out from just under its label down to the next
     label (or the end of the page). A question that goes over to the next page is joined into ONE picture.
     The label line, the running page header/footer and the repeated watermark / logo pictures are left out.
  3. Reads the "Answers (All Topics)" PDF (rows: serial, paper code, question number, answer letter) and matches every
     question to its letter by serial number. A question with no answer, or whose paper/question number does not agree with
     the answer file, is REPORTED and left out. The script never guesses.
  4. Writes, into the output folder:
        <name>.pack.json   the ONE file you upload on the admin page (questions + pictures + letters, all inside)
        images/            the same pictures as normal files, so you can look at them
        report.txt         every problem found (none = all good)
        review-sample.html 10 random questions with their letters, to check by eye (open it in a browser)
        review-all.html    every question with its letter

THE ANSWER LETTERS ARE ONLY IN THE PACK FILE. Keep the pack and the output folder PRIVATE (they hold the answer key). The
site stores each letter only on the teacher side and never sends it to a student.

PACKAGES (this script asks nothing and installs nothing):
  PyMuPDF   REQUIRED     pip install pymupdf
  Pillow    OPTIONAL     pip install pillow     (without it the pictures are saved as JPEG; with it as smaller WebP)

HOW TO RUN (Windows PowerShell, from the project folder):
  python scripts\\make_picture_mcq_pack.py ^
     --pdf "C:\\Users\\<you>\\Downloads\\Biology 9700 Paper 1 - Enzymes.pdf" ^
     --answers "C:\\Users\\<you>\\Downloads\\Biology 9700 Paper 1 - Answers _All Topics_.pdf"
The output goes to  %USERPROFILE%\\bio-packs\\<pdf name>\\  (outside the project, so it can never be committed).
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import html
import io
import json
import os
import random
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

try:
    import pymupdf  # PyMuPDF >= 1.24 (the old name `fitz` still works but is deprecated)
except ImportError:  # pragma: no cover - only when the package is missing
    print("PyMuPDF is not installed. Run:  pip install pymupdf", file=sys.stderr)
    raise SystemExit(2)

try:  # Pillow is optional: it only makes the pictures smaller (WebP)
    from PIL import Image  # type: ignore
except Exception:  # noqa: BLE001
    Image = None  # type: ignore

PROJECT_ROOT = Path(__file__).resolve().parent.parent

# A label line: "461. 9700_s20_qp_11"  (optionally followed by "Q: 12" on the same line)
LABEL_RE = re.compile(r"^\s*(\d{1,6})\.\s+(\d{4}_[a-z]\d{2}_qp_\d{2})(?:\s+Q:\s*(\d{1,3}))?\s*$")
QNUM_RE = re.compile(r"^\s*Q:\s*(\d{1,3})\s*$")
CHAPTER_RE = re.compile(r"^\s*Chapter\s+(\d+)\s*$", re.IGNORECASE)
# One row of the answer key, read from the page text with all white space squeezed to single spaces.
ANSWER_ROW_RE = re.compile(r"(?<![\w.])(\d{1,6}) (\d{4}_[a-z]\d{2}_qp_\d{2}) (\d{1,3}) ([A-D])(?![\w])")
PAPER_CODE_RE = re.compile(r"\d{4}_[a-z]\d{2}_qp_\d{2}")

SESSIONS = {"m": "Feb/March", "s": "May/June", "w": "Oct/Nov"}


# --------------------------------------------------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------------------------------------------------
def source_label(paper: str, qnum: int) -> str:
    """'9700_s20_qp_11' + 12 -> 'May/June 2020 · Paper 11 · Question 12' (what the student sees above the picture)."""
    m = re.fullmatch(r"\d{4}_([a-z])(\d{2})_qp_(\d{2})", paper)
    if not m:
        return f"{paper} · Question {qnum}"
    session = SESSIONS.get(m.group(1), m.group(1))
    return f"{session} 20{m.group(2)} · Paper {m.group(3)} · Question {qnum}"


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "pack"


# --------------------------------------------------------------------------------------------------------------------
# 1. the answer key
# --------------------------------------------------------------------------------------------------------------------
@dataclass
class AnswerKey:
    by_serial: dict[int, tuple[str, int, str]] = field(default_factory=dict)  # serial -> (paper, question number, letter)
    duplicate_serials: dict[int, list[tuple[str, int, str]]] = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)  # about the whole answer file; a gap only matters if this PDF needs that serial

    def by_paper_question(self) -> dict[tuple[str, int], list[int]]:
        out: dict[tuple[str, int], list[int]] = {}
        for serial, (paper, q, _letter) in self.by_serial.items():
            out.setdefault((paper, q), []).append(serial)
        return out


def parse_answer_text(text: str) -> AnswerKey:
    """Read the answer rows out of the text of the answers file. Pure (no PDF), so it is easy to test."""
    squeezed = re.sub(r"\s+", " ", text)
    key = AnswerKey()
    rows = ANSWER_ROW_RE.findall(squeezed)
    seen: dict[int, list[tuple[str, int, str]]] = {}
    for serial_s, paper, q_s, letter in rows:
        seen.setdefault(int(serial_s), []).append((paper, int(q_s), letter))
    for serial, entries in seen.items():
        if len(set(entries)) == 1:
            key.by_serial[serial] = entries[0]
        else:  # two different rows with the same serial: we cannot know which is right, so use neither
            key.duplicate_serials[serial] = entries
            key.notes.append(f"answer file: serial {serial} appears with different rows {entries}; not used")
    # Paper codes that did not become a row (an unreadable letter, a broken line ...): say so.
    code_count = len(PAPER_CODE_RE.findall(squeezed))
    if code_count != len(rows):
        key.notes.append(
            f"answer file: {code_count} paper codes found but only {len(rows)} complete rows (serial, paper, question, letter A-D) could be read"
        )
    if key.by_serial:
        lo, hi = min(key.by_serial), max(key.by_serial)
        missing = [s for s in range(lo, hi + 1) if s not in key.by_serial and s not in key.duplicate_serials]
        if missing:
            shown = ", ".join(map(str, missing[:15])) + (" ..." if len(missing) > 15 else "")
            key.notes.append(f"answer file: {len(missing)} serial numbers between {lo} and {hi} have no row ({shown})")
    return key


def read_answer_key(pdf_path: Path) -> AnswerKey:
    with pymupdf.open(pdf_path) as doc:
        text = "\n".join(page.get_text() for page in doc)
    return parse_answer_text(text)


# --------------------------------------------------------------------------------------------------------------------
# 2. finding the question labels and the pictures on every page
# --------------------------------------------------------------------------------------------------------------------
@dataclass
class Label:
    serial: int
    paper: str
    qnum: int | None  # None = the "Q: n" part could not be found (the question is reported, never guessed)
    page: int  # 0-based page number
    y0: float
    y1: float


@dataclass
class Segment:
    page: int
    rect: tuple[float, float, float, float]  # x0, y0, x1, y1 in PDF points


@dataclass
class Question:
    label: Label
    segments: list[Segment] = field(default_factory=list)


def text_lines(page) -> list[tuple[str, tuple[float, float, float, float]]]:
    """Every text line of the page as (text, bbox). Uses the text only (images are not extracted, so it is fast)."""
    out = []
    for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]:
        if block.get("type") != 0:
            continue
        for line in block["lines"]:
            text = "".join(span["text"] for span in line["spans"]).strip()
            if text:
                out.append((text, tuple(line["bbox"])))
    return out


def find_labels(page, page_no: int, problems: list[str]) -> list[Label]:
    lines = text_lines(page)
    labels: list[Label] = []
    for text, bbox in lines:
        m = LABEL_RE.match(text)
        if not m:
            continue
        qnum = int(m.group(3)) if m.group(3) else None
        if qnum is None:  # "Q: 12" is a separate text line at the same height, to the right of the label
            near = [
                (b[0], int(QNUM_RE.match(t).group(1)))  # type: ignore[union-attr]
                for t, b in lines
                if QNUM_RE.match(t) and abs(b[1] - bbox[1]) < 4 and b[0] >= bbox[2] - 1
            ]
            if near:
                qnum = min(near)[1]
        labels.append(Label(int(m.group(1)), m.group(2), qnum, page_no, bbox[1], bbox[3]))
    labels.sort(key=lambda lab: lab.y0)
    return labels


def find_overlay_xrefs(doc, min_share: float = 0.6) -> set[int]:
    """Pictures that repeat on most pages (logos, the big watermark): they are not part of any question."""
    if len(doc) < 3:
        return set()
    counts: dict[int, int] = {}
    for page in doc:
        for img in page.get_images(full=True):
            counts[img[0]] = counts.get(img[0], 0) + 1
    return {xref for xref, n in counts.items() if n >= max(3, min_share * len(doc))}


def content_images(page, overlays: set[int], header: float, footer_gap: float) -> list[tuple[float, float, float, float]]:
    """Bounding boxes of the question pictures on this page (not logos / watermarks / header / footer)."""
    height = page.rect.height
    boxes = []
    for info in page.get_image_info(xrefs=True):
        if info.get("xref") in overlays:
            continue
        x0, y0, x1, y1 = info["bbox"]
        if y1 <= header or y0 >= height - footer_gap or (y1 - y0) < 12 or (x1 - x0) < 12:
            continue
        boxes.append((x0, y0, x1, y1))
    boxes.sort(key=lambda b: b[1])
    return boxes


def union(boxes: list[tuple[float, float, float, float]]) -> tuple[float, float, float, float]:
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def collect_questions(doc, overlays: set[int], header: float, footer_gap: float, pad: float, problems: list[str]) -> list[Question]:
    """Walk the pages in order and give every label its picture pieces (a question may continue on the next page)."""
    questions: list[Question] = []
    open_q: Question | None = None
    for page_no, page in enumerate(doc):
        labels = find_labels(page, page_no, problems)
        boxes = content_images(page, overlays, header, footer_gap)
        page_w, page_h = page.rect.width, page.rect.height
        line_tops = [bbox[1] for _t, bbox in text_lines(page)]
        bottom_limit = page_h - footer_gap

        def add_segment(q: Question, band_boxes, top_limit: float, bottom: float) -> None:
            x0, y0, x1, y1 = union(band_boxes)
            # never let the margin run into the text just below the picture (a page number, the next label)
            below = [ty for ty in line_tops if y1 - pad <= ty]
            if below:
                bottom = min(bottom, max(min(below) - 0.5, y1))  # (never cut into the picture itself)
            rect = (max(0.0, x0 - pad), max(top_limit, y0 - pad), min(page_w, x1 + pad), min(bottom, y1 + pad))
            if rect[2] - rect[0] > 5 and rect[3] - rect[1] > 5:
                q.segments.append(Segment(page_no, rect))

        first_y = labels[0].y0 if labels else None
        before = [b for b in boxes if first_y is None or b[3] <= first_y + 1]
        if before:
            if open_q is not None:  # the rest of the question that began on the previous page
                add_segment(open_q, before, header, (first_y - 0.5) if first_y is not None else page_h)
            elif questions:  # pictures after the first question but with no question to belong to
                problems.append(f"page {page_no + 1}: a picture with no question label above it was ignored")
        for i, lab in enumerate(labels):
            nxt_y = labels[i + 1].y0 if i + 1 < len(labels) else page_h  # the last picture of a page may run lower than the footer line
            band = [b for b in boxes if b[1] >= lab.y1 - 1 and b[3] <= nxt_y + 1]
            q = Question(lab)
            questions.append(q)
            open_q = q
            if band:
                add_segment(q, band, lab.y1 + 0.5, nxt_y - 0.5)
    return questions


# --------------------------------------------------------------------------------------------------------------------
# 3. cutting a question out and saving it
# --------------------------------------------------------------------------------------------------------------------
def render_question(doc, q: Question, max_width_px: int, max_zoom: float):
    """Join the pieces of one question into one white page and render it. Returns a PyMuPDF Pixmap."""
    widths = [s.rect[2] - s.rect[0] for s in q.segments]
    heights = [s.rect[3] - s.rect[1] for s in q.segments]
    out = pymupdf.open()
    page = out.new_page(width=max(widths), height=sum(heights))
    y = 0.0
    for seg, w, h in zip(q.segments, widths, heights):
        page.show_pdf_page(pymupdf.Rect(0, y, w, y + h), doc, seg.page, clip=pymupdf.Rect(*seg.rect))
        y += h
    zoom = min(max_zoom, max_width_px / max(widths))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    out.close()
    return trim_bottom(pix)


def _dark_share(pix, y: int) -> float:
    """Share of the pixels in row y that are not white (looks at the green channel only: cheap and enough)."""
    row = pix.samples[y * pix.stride : y * pix.stride + pix.width * pix.n]
    return sum(1 for b in row[1 :: pix.n] if b < 215) / pix.width


def trim_bottom(pix, pad_px: int = 6):
    """Cut off blank space and the thin horizontal separator rule(s) at the bottom of a question; keep a few pixels of margin."""
    y = pix.height - 1
    while True:
        while y > 0 and _dark_share(pix, y) < 0.002:  # blank rows
            y -= 1
        thick = 0
        while y - thick > 0 and _dark_share(pix, y - thick) > 0.5:  # a long line across the picture (not text, not a diagram)
            thick += 1
        if 0 < thick <= 8:  # a rule: drop it and look again (there can be a second one further up)
            y -= thick
        else:
            break
    new_h = min(pix.height, y + 1 + pad_px)
    if new_h >= pix.height or new_h < 20:
        return pix
    # keep the first new_h rows exactly as they are (a plain slice of the pixel bytes: no scaling)
    return pymupdf.Pixmap(pix.colorspace, pix.width, new_h, pix.samples[: pix.stride * new_h], pix.alpha)


def encode_image(pix, fmt: str, quality: int) -> tuple[bytes, str, str]:
    """(bytes, mime type, file extension). webp needs Pillow; without it the picture is a JPEG."""
    if fmt == "webp" and Image is not None:
        img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
        buf = io.BytesIO()
        img.save(buf, format="WEBP", quality=quality, method=6)
        return buf.getvalue(), "image/webp", "webp"
    if fmt == "png":
        return pix.tobytes("png"), "image/png", "png"
    return pix.tobytes("jpeg", jpg_quality=quality), "image/jpeg", "jpg"


# --------------------------------------------------------------------------------------------------------------------
# 4. matching the answers, building the pack
# --------------------------------------------------------------------------------------------------------------------
def chapter_topic(doc) -> str | None:
    """'Chapter 3' followed by 'Enzymes' on the first pages -> '3 Enzymes'."""
    for page in doc:
        lines = sorted(text_lines(page), key=lambda t: (round(t[1][1]), t[1][0]))
        for i, (text, _bbox) in enumerate(lines):
            m = CHAPTER_RE.match(text)
            if m and i + 1 < len(lines):
                name = lines[i + 1][0].strip()
                if name and not LABEL_RE.match(name):
                    return f"{m.group(1)} {name}"
        if page.number >= 3:
            break
    return None


@dataclass
class Built:
    questions: list[dict]
    problems: list[str]
    files: dict[str, bytes]  # relative file name -> picture bytes
    total_found: int = 0  # how many question labels the PDF has (matched or not)
    notes: list[str] = field(default_factory=list)  # facts about the answer file (not problems of this PDF)


def match_answers(questions: list[Question], key: AnswerKey, problems: list[str]) -> dict[int, str]:
    """serial -> letter for the questions whose label AGREES with the answer file. Everything else is reported."""
    by_pq = key.by_paper_question()
    label_count: dict[int, int] = {}
    for q in questions:
        label_count[q.label.serial] = label_count.get(q.label.serial, 0) + 1
    letters: dict[int, str] = {}
    for q in questions:
        lab = q.label
        who = f"serial {lab.serial} ({lab.paper} Q{lab.qnum if lab.qnum is not None else '?'}, page {lab.page + 1})"
        if label_count[lab.serial] > 1:
            problems.append(f"{who}: this serial number appears more than once in the PDF; left out")
        elif lab.qnum is None:
            problems.append(f"{who}: the question number (Q: n) was not found next to the label; left out")
        elif lab.serial in key.duplicate_serials:
            problems.append(f"{who}: the answer file has conflicting rows for this serial; left out")
        elif lab.serial not in key.by_serial:
            other = by_pq.get((lab.paper, lab.qnum))
            extra = f" (the same paper and question is in the answer file under serial {', '.join(map(str, other))}; not used)" if other else ""
            problems.append(f"{who}: NO ANSWER in the answer file{extra}")
        else:
            paper, qnum, letter = key.by_serial[lab.serial]
            if (paper, qnum) != (lab.paper, lab.qnum):
                problems.append(
                    f"{who}: MISMATCH, the answer file says serial {lab.serial} is {paper} Q{qnum} (letter {letter}); left out"
                )
            elif not q.segments:
                problems.append(f"{who}: no picture was found under this label; left out")
            else:
                letters[lab.serial] = letter
    return letters


def build_pack(
    pdf_path: Path,
    key: AnswerKey,
    topic: str | None,
    level: str,
    fmt: str = "webp",
    quality: int = 80,
    max_width_px: int = 1200,
    max_zoom: float = 3.0,
    header: float = 55.0,
    footer_gap: float = 80.0,
    pad: float = 3.0,
) -> Built:
    problems: list[str] = []
    with pymupdf.open(pdf_path) as doc:
        topic = topic or chapter_topic(doc)
        if topic and re.search(r"[\x00-\x1f\x7f]", topic):  # a ligature (fi, fl) the PDF could not give as text: do not guess it
            raise SystemExit(f"The chapter heading has an unreadable character ({topic!r}). Pass the right name with --topic \"16 Biodiversity, classification and conservation\".")
        if not topic:
            raise SystemExit("Could not read the chapter heading ('Chapter N' then the name). Pass --topic \"3 Enzymes\".")
        overlays = find_overlay_xrefs(doc)
        for page in doc:  # take the repeated logos / watermark out of the (in-memory) copy, so they never appear in a crop
            for xref in overlays & {img[0] for img in page.get_images(full=True)}:
                page.delete_image(xref)
        questions = collect_questions(doc, overlays, header, footer_gap, pad, problems)
        letters = match_answers(questions, key, problems)

        out_questions: list[dict] = []
        files: dict[str, bytes] = {}
        stem = slug(topic)
        for q in questions:
            lab = q.label
            if lab.serial not in letters:
                continue
            pix = render_question(doc, q, max_width_px, max_zoom)
            data, mime, ext = encode_image(pix, fmt, quality)
            name = f"{stem}-{lab.serial:04d}.{ext}"
            files[name] = data
            out_questions.append(
                {
                    "serial": lab.serial,
                    "paper": lab.paper,
                    "question_number": lab.qnum,
                    "topic": topic,
                    "level": level,
                    "source_label": source_label(lab.paper, lab.qnum or 0),
                    "answer": letters[lab.serial],
                    "pages": sorted({s.page + 1 for s in q.segments}),
                    "image_file": f"images/{name}",
                    "image_type": mime,
                    "image_bytes": len(data),
                    "image_width": pix.width,
                    "image_height": pix.height,
                    "image_sha256": hashlib.sha256(data).hexdigest(),
                }
            )
        total_labels = len(questions)
    return Built(out_questions, problems, files, total_labels, list(key.notes))


def write_outputs(built: Built, out_dir: Path, pdf_path: Path, answers_path: Path, sample: int, seed: int) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    img_dir = out_dir / "images"
    img_dir.mkdir(exist_ok=True)
    for old in img_dir.iterdir():  # a re-run replaces the previous pictures
        if old.is_file():
            old.unlink()
    for name, data in built.files.items():
        (img_dir / name).write_bytes(data)

    questions = []
    for q in built.questions:
        item = dict(q)
        item["image_base64"] = base64.b64encode(built.files[Path(q["image_file"]).name]).decode("ascii")
        questions.append(item)
    pack = {
        "format": "picture-mcq-pack",
        "version": 1,
        "source": {"pdf": pdf_path.name, "answers": answers_path.name},
        "questions": questions,
    }
    topic = built.questions[0]["topic"] if built.questions else "pack"
    pack_path = out_dir / f"{slug(topic)}.pack.json"
    pack_path.write_text(json.dumps(pack, ensure_ascii=False), encoding="utf-8")

    lines = [
        f"PDF:      {pdf_path.name}",
        f"Answers:  {answers_path.name}",
        f"Questions found in the PDF: {built.total_found}",
        f"Questions in the pack:      {len(built.questions)}",
        f"Left out / problems:        {len(built.problems)}",
        "",
    ]
    lines += [f" - {p}" for p in built.problems] or ["No problems found."]
    if built.notes:
        lines += ["", "Notes about the answer file (they only matter if they touch a question of this PDF; a needed one is listed above):"]
        lines += [f" - {n}" for n in built.notes]
    (out_dir / "report.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")

    def card(q: dict) -> str:
        return (
            f'<section><h2>{html.escape(q["source_label"])} <small>(serial {q["serial"]}, {html.escape(q["paper"])} Q{q["question_number"]})</small></h2>'
            f'<p class="a">Answer: <b>{html.escape(q["answer"])}</b></p><img src="{html.escape(q["image_file"])}" alt="question"></section>'
        )

    css = "body{font-family:sans-serif;max-width:900px;margin:1rem auto;padding:0 1rem}section{border:1px solid #bbb;margin:1rem 0;padding:.5rem}img{max-width:100%}.a{font-size:1.4rem}small{font-weight:normal;color:#555}"
    rng = random.Random(seed)
    picked = rng.sample(built.questions, min(sample, len(built.questions)))
    for fname, items, title in (
        ("review-sample.html", picked, f"{len(picked)} random questions to check"),
        ("review-all.html", built.questions, "All questions"),
    ):
        (out_dir / fname).write_text(
            f'<!doctype html><meta charset="utf-8"><title>{title}</title><style>{css}</style><h1>{title}</h1>'
            + "".join(card(q) for q in items),
            encoding="utf-8",
        )
    return pack_path


# --------------------------------------------------------------------------------------------------------------------
# command line
# --------------------------------------------------------------------------------------------------------------------
def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="Make a picture multiple-choice pack from a topical PDF + the answers PDF.")
    ap.add_argument("--pdf", required=True, type=Path, help="the topical PDF, e.g. 'Biology 9700 Paper 1 - Enzymes.pdf'")
    ap.add_argument("--answers", required=True, type=Path, help="the 'Answers (All Topics)' PDF")
    ap.add_argument("--out", type=Path, default=None, help=r"output folder (default: %%USERPROFILE%%\bio-packs\<pdf name>)")
    ap.add_argument("--topic", default=None, help='topic name; default = read from the chapter heading, e.g. "3 Enzymes"')
    ap.add_argument("--level", default="AS", choices=["AS", "A2"], help="level of every question (default AS: Paper 1 is AS)")
    ap.add_argument("--format", default="webp", choices=["webp", "jpeg", "png"], help="picture format (webp needs Pillow; else jpeg is used)")
    ap.add_argument("--quality", type=int, default=80)
    ap.add_argument("--max-width", type=int, default=1200, help="widest picture in pixels (default 1200: sharp on a phone)")
    ap.add_argument("--sample", type=int, default=10, help="how many random questions go in review-sample.html")
    ap.add_argument("--seed", type=int, default=None, help="random seed for the sample (default: different each run)")
    ap.add_argument("--allow-inside-project", action="store_true", help="allow an output folder inside the project (not recommended)")
    args = ap.parse_args(argv)

    if not args.pdf.is_file() or not args.answers.is_file():
        print("A PDF file was not found. Check the --pdf and --answers paths.", file=sys.stderr)
        return 2
    out_dir = args.out or (Path(os.environ.get("USERPROFILE", str(Path.home()))) / "bio-packs" / slug(args.pdf.stem))
    try:
        out_dir.resolve().relative_to(PROJECT_ROOT)
        inside = True
    except ValueError:
        inside = False
    if inside and not args.allow_inside_project:
        print(f"Refusing to write inside the project folder ({out_dir}). The pack holds the answer key; keep it outside git.", file=sys.stderr)
        return 2

    key = read_answer_key(args.answers)
    if not key.by_serial:
        print("No answer rows could be read from the answers file.", file=sys.stderr)
        return 2
    if args.format == "webp" and Image is None:
        print("Note: Pillow is not installed, so the pictures are saved as JPEG (pip install pillow gives smaller WebP).")

    with pymupdf.open(args.pdf) as probe:
        total_pages = len(probe)
    built = build_pack(args.pdf, key, args.topic, args.level, args.format, args.quality, args.max_width)
    seed = args.seed if args.seed is not None else random.SystemRandom().randrange(1_000_000)
    pack_path = write_outputs(built, out_dir, args.pdf, args.answers, args.sample, seed)

    print(f"Pages: {total_pages}   questions in the pack: {len(built.questions)}   problems: {len(built.problems)}")
    for p in built.problems[:40]:
        print(" -", p)
    if len(built.problems) > 40:
        print(f" ... and {len(built.problems) - 40} more (see report.txt)")
    for n in built.notes:
        print(" (note)", n)
    print(f"\nPack file : {pack_path}")
    print(f"Pictures  : {out_dir / 'images'}")
    print(f"Check them: {out_dir / 'review-sample.html'}  (10 random)   {out_dir / 'review-all.html'}  (all)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
