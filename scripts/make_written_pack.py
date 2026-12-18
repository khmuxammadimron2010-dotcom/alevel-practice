#!/usr/bin/env python
"""
Make a "topical pack" (written questions: a question PICTURE + the official mark scheme PICTURE) from a Cambridge topical PDF and the
matching "Answers (All Topics)" PDF, for Biology 9700 Paper 2. The pack file is read by the existing admin page
Questions -> Import a topical pack (pictures), exactly like the Computer Science packs.

Two steps, because the marks of each question are printed INSIDE the pictures (there is no text to read):
  1. cut     python scripts\\make_written_pack.py cut   --pdf "<topic>.pdf" --answers "<answers>.pdf" --out "<folder>"
             -> <folder>\\images\\q-0013.png and ms-0013.png (question + its mark scheme, matched by serial AND paper code AND question
                number; anything that does not agree is reported and left out), manifest.json, and an empty marks.json
  2. (somebody looks at the pictures and fills marks.json: for each serial the parts and their marks, e.g.
        "13": [{"l": "(a)(i)", "m": 1}, {"l": "(a)(ii)", "m": 2}, {"l": "(b)(i)", "m": 1}])
  3. build   python scripts\\make_written_pack.py build --out "<folder>" --topic-name "Enzymes (Paper 2)" --chapter 3
             -> <folder>\\<name>.pack.json (upload it on the admin page; level AS/A2 is chosen on that page)

Same packages as make_picture_mcq_pack.py (PyMuPDF only; no Pillow needed: the pictures are PNG, which the importer requires).
The output holds the official mark scheme: keep it OUTSIDE the project and out of git.
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_picture_mcq_pack as mp  # noqa: E402

pymupdf = mp.pymupdf

# "13. 9700_w20_qp_21  Q: 2"  /  "13. 9700_w20_ms_21  Q: 2": the same labels as the multiple-choice PDFs, with qp (question) or ms (scheme)
mp.LABEL_RE = re.compile(r"^\s*(\d{1,6})\.\s+(\d{4}_[a-z]\d{2}_(?:qp|ms)_\d{2})(?:\s+Q:\s*(\d{1,3}))?\s*$")


def cut_all(pdf: Path, max_width: int, problems: list[str]) -> dict[int, dict]:
    """Every labelled picture of a PDF, as {serial: {paper, qnum, png bytes, page, width, height}}."""
    out: dict[int, dict] = {}
    with pymupdf.open(pdf) as doc:
        overlays = mp.find_overlay_xrefs(doc)
        for page in doc:
            for xref in overlays & {img[0] for img in page.get_images(full=True)}:
                page.delete_image(xref)
        questions = mp.collect_questions(doc, overlays, 55.0, 80.0, 3.0, problems)
        count: dict[int, int] = {}
        for q in questions:
            count[q.label.serial] = count.get(q.label.serial, 0) + 1
        for q in questions:
            lab = q.label
            who = f"serial {lab.serial} ({lab.paper} Q{lab.qnum if lab.qnum is not None else '?'}, page {lab.page + 1} of {pdf.name})"
            if count[lab.serial] > 1:
                problems.append(f"{who}: this serial appears more than once; left out")
            elif lab.qnum is None:
                problems.append(f"{who}: no question number next to the label; left out")
            elif not q.segments:
                problems.append(f"{who}: no picture under this label; left out")
            else:
                pix = mp.render_question(doc, q, max_width, 3.0)
                out[lab.serial] = {"paper": lab.paper, "qnum": lab.qnum, "png": pix.tobytes("png"), "pages": sorted({s.page + 1 for s in q.segments}), "w": pix.width, "h": pix.height}
    return out


def cut_topic(pdf: Path, out: Path, schemes: dict, max_width: int, topic_name: str | None = None) -> int:
    problems: list[str] = []
    questions = cut_all(pdf, max_width, problems)
    args = type('A', (), {'out': out})()
    (out / "images").mkdir(parents=True, exist_ok=True)
    manifest = []
    for serial in sorted(questions):
        q = questions[serial]
        ms = schemes.get(serial)
        who = f"serial {serial} ({q['paper']} Q{q['qnum']})"
        if "_qp_" not in q["paper"]:
            problems.append(f"{who}: the topic PDF label is not a question paper (qp); left out")
            continue
        if ms is None:
            problems.append(f"{who}: NO MARK SCHEME with this serial in the answers PDF; left out")
            continue
        if (ms["paper"], ms["qnum"]) != (q["paper"].replace("_qp_", "_ms_"), q["qnum"]):
            problems.append(f"{who}: MISMATCH, the answers PDF says serial {serial} is {ms['paper']} Q{ms['qnum']}; left out")
            continue
        (out / "images" / f"q-{serial:04d}.png").write_bytes(q["png"])
        (out / "images" / f"ms-{serial:04d}.png").write_bytes(ms["png"])
        manifest.append(
            {"serial": serial, "paper": q["paper"], "question_number": q["qnum"], "src": mp.source_label(q["paper"], q["qnum"]).replace("Question", "Question"),
             "q_file": f"images/q-{serial:04d}.png", "ms_file": f"images/ms-{serial:04d}.png", "q_pages": q["pages"], "ms_pages": ms["pages"]}
        )
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding="utf-8")
    marks_path = out / "marks.json"
    if not marks_path.exists():
        marks_path.write_text(json.dumps({str(m["serial"]): None for m in manifest}, indent=1), encoding="utf-8")
    (out / "report.txt").write_text(f"questions cut: {len(manifest)}\nproblems: {len(problems)}\n" + "\n".join(f" - {p}" for p in problems) + "\n", encoding="utf-8")
    print(f"{pdf.name}: {len(manifest)} questions cut, {len(problems)} problems")
    for p in problems[:30]:
        print(" -", p)
    return 0


def clean_topic(raw: str) -> str:
    """'4 Cell membranes and transpot' / 'classi\x1ccation' -> readable names (a ligature the PDF could not give as text is rebuilt)."""
    t = raw.replace("\x1c", "fi").replace("transpot", "transport").replace("Transpot", "Transport")
    return re.sub(r"\s+", " ", t).strip()


def cmd_cut(args) -> int:
    problems: list[str] = []
    schemes = cut_all(args.answers, args.max_width, problems)  # the answers PDF is cut ONCE for every topic
    pdfs = sorted(args.pdf.glob("*.pdf")) if args.pdf.is_dir() else [args.pdf]
    for pdf in pdfs:
        if "Answers" in pdf.name or (args.only and args.only not in pdf.name):
            continue
        with pymupdf.open(pdf) as doc:
            topic = mp.chapter_topic(doc) or pdf.stem
        topic = clean_topic(topic)
        n, _, name = topic.partition(" ")
        folder = args.out / f"{int(n):02d}-{mp.slug(name)}" if n.isdigit() else args.out / mp.slug(pdf.stem)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "topic.txt").write_text(topic, encoding="utf-8")
        cut_topic(pdf, folder, schemes, args.max_width)
    return 0


def number_repeated_groups(parts: list[dict]) -> list[dict]:
    """A picture that holds TWO questions repeats labels ((a), (b) ... twice). The site needs every label once, so a repeat starts a
    new group and every label gets its group number in front: (a) -> 1(a), (a) -> 2(a). Labels that are already unique stay as they are."""
    labels = [p["l"] for p in parts]
    if len(set(labels)) == len(labels):
        return parts
    group, seen, out = 1, set(), []
    for p in parts:
        if p["l"] in seen:
            group += 1
            seen = set()
        seen.add(p["l"])
        out.append({"l": f"{group}{p['l']}", "m": p["m"]})
    return out


def cmd_build(args) -> int:
    out = args.out
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    marks = json.loads((out / "marks.json").read_text(encoding="utf-8"))
    qs, skipped = [], []
    for m in manifest:
        parts = marks.get(str(m["serial"]))
        if not parts:
            skipped.append(f"serial {m['serial']}: no marks filled in; left out")
            continue
        ok = isinstance(parts, list) and all(isinstance(p, dict) and isinstance(p.get("l"), str) and p["l"].strip() and isinstance(p.get("m"), int) and p["m"] >= 1 for p in parts)
        if not ok:
            skipped.append(f"serial {m['serial']}: the parts need a label and a whole number of marks; left out")
            continue
        parts = number_repeated_groups(parts)
        q_png = (out / m["q_file"]).read_bytes()
        ms_png = (out / m["ms_file"]).read_bytes()
        qs.append({"id": f"{args.chapter}-{m['serial']}", "n": m["serial"], "src": m["src"], "code": m["paper"], "oq": m["question_number"], "parts": parts,
                   "q": [base64.b64encode(q_png).decode("ascii"), 0, 0], "ms": [base64.b64encode(ms_png).decode("ascii"), 0, 0]})
    pack = {"chapters": [{"n": str(args.chapter), "name": args.topic_name, "subs": [{"code": str(args.chapter), "name": args.topic_name, "qs": qs}]}]}
    path = out / f"{args.chapter}-{mp.slug(args.topic_name)}.pack.json"
    path.write_text(json.dumps(pack, ensure_ascii=False), encoding="utf-8")
    print(f"{len(qs)} questions in {path} ({path.stat().st_size // 1_000_000} MB); {len(skipped)} left out")
    for s in skipped[:30]:
        print(" -", s)
    return 0


def cmd_buildall(args) -> int:
    """Build one pack per topic folder under --out (each folder has topic.txt, manifest.json, marks.json)."""
    for folder in sorted(p for p in args.out.iterdir() if p.is_dir() and (p / "topic.txt").exists()):
        topic = (folder / "topic.txt").read_text(encoding="utf-8").strip()
        n, _, name = topic.partition(" ")
        sub = type("A", (), {"out": folder, "chapter": int(n) if n.isdigit() else 0, "topic_name": f"{name}{args.suffix}"})()
        cmd_build(sub)
    return 0


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("cut")
    c.add_argument("--pdf", required=True, type=Path)
    c.add_argument("--answers", required=True, type=Path)
    c.add_argument("--out", required=True, type=Path)
    c.add_argument("--max-width", type=int, default=1000)
    c.add_argument("--only", default="", help="only PDFs whose file name contains this text, e.g. \"Paper 2\"")
    b = sub.add_parser("build")
    b.add_argument("--out", required=True, type=Path)
    b.add_argument("--topic-name", required=True)
    b.add_argument("--chapter", required=True, type=int)
    ba = sub.add_parser("buildall")
    ba.add_argument("--out", required=True, type=Path)
    ba.add_argument("--suffix", default=" (Paper 2)", help='added to every topic name, e.g. " (Paper 4)"')
    args = ap.parse_args()
    try:
        args.out.resolve().relative_to(mp.PROJECT_ROOT)
        print("Refusing to write inside the project folder (the pack holds the mark scheme).", file=sys.stderr)
        return 2
    except ValueError:
        pass
    return {"cut": cmd_cut, "build": cmd_build, "buildall": cmd_buildall}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
