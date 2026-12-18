"""
Tests for scripts/make_picture_mcq_pack.py, using SYNTHETIC pages (made here with PyMuPDF; no real paper is needed).

Run by hand:   python tests\\python\\test_make_picture_mcq_pack.py
`npm test` runs this file too (tests/picture-mcq-script.test.ts), and skips it with a clear message when Python or PyMuPDF is missing.

What the synthetic pages look like (like the real Cambridge topical PDFs):
  - a running header text, a page number, a logo picture in the header, a big watermark picture and a logo in the footer
    (the SAME pictures on every page)
  - before each question a small text label, "461. 9700_s20_qp_11" and, to its right, "Q: 12"
  - the question itself is ONE picture under its label; here every picture is a flat colour so the tests can tell
    exactly which pixels ended up in a crop
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import make_picture_mcq_pack as mp  # noqa: E402

PAGE_W, PAGE_H = 595, 842
RED, BLUE, ORANGE, PURPLE = (200, 30, 30), (30, 30, 200), (230, 140, 20), (120, 30, 160)
GREEN_WATERMARK = (0, 200, 0)
GREY_LOGO = (90, 90, 90)


def png(color, w=60, h=30) -> bytes:
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, w, h), False)
    pix.set_rect(pix.irect, color)
    return pix.tobytes("png")


def make_pdf(path: Path, pages: list[dict]) -> None:
    """pages = [{"labels": [(y, serial, paper, qnum)], "pictures": [(x0, y0, x1, y1, colour)], "extra_text": [(y, text)]}]"""
    doc = pymupdf.open()
    shared: dict[str, int] = {}
    for number, spec in enumerate(pages, start=1):
        page = doc.new_page(width=PAGE_W, height=PAGE_H)
        page.insert_text((412, 46), "CHAPTER 3. TEST", fontsize=9)  # running header
        page.insert_text((71, 47), str(200 + number), fontsize=9)
        page.insert_text((287, 768), str(200 + number), fontsize=9)  # page number at the bottom
        for name, rect, colour in (("logo", pymupdf.Rect(14, 14, 223, 30), GREY_LOGO), ("mark", pymupdf.Rect(114, 237, 481, 605), GREEN_WATERMARK), ("foot", pymupdf.Rect(373, 795, 581, 828), GREY_LOGO)):
            if name in shared:
                page.insert_image(rect, xref=shared[name], keep_proportion=False)
            else:
                shared[name] = page.insert_image(rect, stream=png(colour, 100, 60), keep_proportion=False)
        for y, serial, paper, qnum in spec.get("labels", []):
            page.insert_text((65, y + 9), f"{serial}. {paper}", fontsize=8)
            page.insert_text((163, y + 9), f"Q: {qnum}", fontsize=8)
        for y, text in spec.get("extra_text", []):
            page.insert_text((65, y), text, fontsize=11)
        for x0, y0, x1, y1, colour in spec.get("pictures", []):
            page.insert_image(pymupdf.Rect(x0, y0, x1, y1), stream=png(colour, 200, 80), keep_proportion=False)
    doc.save(path)
    doc.close()


def colours_in(pix) -> set[tuple[int, int, int]]:
    seen = set()
    s = pix.samples
    for i in range(0, len(s), pix.n * 7):  # every 7th pixel is plenty for flat colours
        seen.add((s[i], s[i + 1], s[i + 2]))
    return seen


def count_close(colours, target, tol=12) -> int:
    return sum(1 for c in colours if all(abs(c[i] - target[i]) <= tol for i in range(3)))


def key_for(rows: list[tuple[int, str, int, str]]) -> mp.AnswerKey:
    text = "\n".join(f"{s} {p} \n{q} {l} " for s, p, q, l in rows)
    return mp.parse_answer_text(text)


class AnswerKeyTests(unittest.TestCase):
    def test_reads_rows_in_the_layout_the_real_file_has(self):
        text = "Appendix A\nAnswers\n701\n702 \n \nSN \nPaper \nQ. No. \nAnswer \n1 9700_m20_qp_12 \n1 C \n2 9700_s20_qp_11 \n1 B \n3 9700_s20_qp_11 \n3 D \n"
        key = mp.parse_answer_text(text)
        self.assertEqual(key.by_serial, {1: ("9700_m20_qp_12", 1, "C"), 2: ("9700_s20_qp_11", 1, "B"), 3: ("9700_s20_qp_11", 3, "D")})
        self.assertEqual(key.notes, [])

    def test_rows_split_over_a_page_break_and_a_page_number_in_between(self):
        key = mp.parse_answer_text("5 9700_s20_qp_12 \n1 C \n702 \n6 9700_s20_qp_12 \n2 A ")
        self.assertEqual(set(key.by_serial), {5, 6})

    def test_a_letter_that_is_not_a_to_d_is_not_a_row_and_is_noted(self):
        key = mp.parse_answer_text("1 9700_m20_qp_12 \n1 C \n2 9700_s20_qp_11 \n1 X \n3 9700_s20_qp_11 \n3 D ")
        self.assertEqual(set(key.by_serial), {1, 3})
        self.assertTrue(any("paper codes found but only 2 complete rows" in n for n in key.notes))
        self.assertTrue(any("2" in n and "no row" in n for n in key.notes))

    def test_conflicting_rows_for_one_serial_are_not_used(self):
        key = mp.parse_answer_text("7 9700_s20_qp_12 \n1 C \n7 9700_s20_qp_13 \n2 D ")
        self.assertNotIn(7, key.by_serial)
        self.assertIn(7, key.duplicate_serials)

    def test_the_same_row_twice_is_fine(self):
        key = mp.parse_answer_text("7 9700_s20_qp_12 \n1 C \n7 9700_s20_qp_12 \n1 C ")
        self.assertEqual(key.by_serial[7], ("9700_s20_qp_12", 1, "C"))

    def test_source_label(self):
        self.assertEqual(mp.source_label("9700_s20_qp_11", 12), "May/June 2020 · Paper 11 · Question 12")
        self.assertEqual(mp.source_label("9700_w19_qp_12", 3), "Oct/Nov 2019 · Paper 12 · Question 3")
        self.assertEqual(mp.source_label("9700_m18_qp_12", 1), "Feb/March 2018 · Paper 12 · Question 1")


class PdfTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)
        cls.pdf = cls.dir / "topic.pdf"
        # page 1: three questions. Page 2: question 4's label is at the very bottom of page 1, its picture continues on page 2
        # (top part on page 1, bottom part on page 2), then question 5. Page 3 and 4: more questions (so the repeated pictures are
        # recognised as page furniture: they repeat on every page).
        pages = [
            {
                "labels": [(70, 1, "9700_s20_qp_11", 12), (300, 2, "9700_s20_qp_12", 13), (520, 3, "9700_w20_qp_11", 14)],
                "extra_text": [(298, "3.2 A heading between two questions")],
                "pictures": [(80, 90, 560, 280, RED), (80, 320, 560, 500, BLUE), (80, 540, 560, 640, ORANGE)],
            },
            {
                "labels": [(690, 4, "9700_w20_qp_12", 2)],
                "pictures": [(80, 705, 560, 760, PURPLE)],  # the top part of question 4, at the bottom of the page
            },
            {
                "labels": [(230, 5, "9700_m19_qp_12", 5)],
                "pictures": [(80, 70, 560, 200, BLUE), (80, 250, 560, 400, RED)],  # (1) the rest of question 4, (2) question 5
            },
            {"labels": [(66, 6, "9700_s19_qp_12", 6)], "pictures": [(80, 85, 560, 235, ORANGE)]},
        ]
        make_pdf(cls.pdf, pages)
        cls.rows = [
            (1, "9700_s20_qp_11", 12, "A"),
            (2, "9700_s20_qp_12", 13, "B"),
            (3, "9700_w20_qp_11", 14, "C"),
            (4, "9700_w20_qp_12", 2, "D"),
            (5, "9700_m19_qp_12", 5, "A"),
            (6, "9700_s19_qp_12", 6, "B"),
        ]
        cls.built = mp.build_pack(cls.pdf, key_for(cls.rows), "3 Test chapter", "AS", fmt="png")

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def pix(self, serial: int):
        name = [q for q in self.built.questions if q["serial"] == serial][0]["image_file"].split("/")[-1]
        return pymupdf.Pixmap(self.built.files[name])

    def test_every_question_is_found_and_matched(self):
        self.assertEqual([q["serial"] for q in self.built.questions], [1, 2, 3, 4, 5, 6])
        self.assertEqual([q["answer"] for q in self.built.questions], ["A", "B", "C", "D", "A", "B"])
        self.assertEqual(self.built.problems, [])
        self.assertEqual(self.built.total_found, 6)
        first = self.built.questions[0]
        self.assertEqual((first["topic"], first["level"], first["question_number"], first["paper"]), ("3 Test chapter", "AS", 12, "9700_s20_qp_11"))
        self.assertEqual(first["source_label"], "May/June 2020 · Paper 11 · Question 12")

    def test_a_crop_has_only_its_own_picture_no_label_header_footer_or_watermark(self):
        for serial, colour in ((1, RED), (2, BLUE), (3, ORANGE)):
            colours = colours_in(self.pix(serial))
            self.assertGreater(count_close(colours, colour), 0, f"question {serial} lost its picture")
            for other in (RED, BLUE, ORANGE, PURPLE, GREEN_WATERMARK, GREY_LOGO):
                if other != colour:
                    self.assertEqual(count_close(colours, other), 0, f"question {serial} contains a foreign colour {other}")
            dark = [c for c in colours if max(c) < 60]  # black text (label / header / page number / heading) would show up here
            self.assertEqual(dark, [], f"question {serial} contains black text")

    def test_the_heading_between_questions_is_not_in_the_previous_question(self):
        self.assertEqual([c for c in colours_in(self.pix(1)) if max(c) < 60], [])

    def test_a_question_that_continues_on_the_next_page_is_joined_into_one_picture(self):
        q4 = [q for q in self.built.questions if q["serial"] == 4][0]
        self.assertEqual(q4["pages"], [2, 3])
        pix = self.pix(4)
        colours = colours_in(pix)
        self.assertGreater(count_close(colours, PURPLE), 0)  # the part at the bottom of page 2
        self.assertGreater(count_close(colours, BLUE), 0)  # the part at the top of page 3
        self.assertEqual(count_close(colours, RED), 0)  # not question 5's picture
        self.assertEqual([c for c in colours if max(c) < 60], [])
        # purple is ABOVE blue: read the colour of a pixel column down the picture
        s, n, stride = pix.samples, pix.n, pix.stride
        first_purple = next(y for y in range(pix.height) if all(abs(a - b) <= 12 for a, b in zip(s[y * stride + 100 * n : y * stride + 100 * n + 3], PURPLE)))
        first_blue = next(y for y in range(pix.height) if all(abs(a - b) <= 12 for a, b in zip(s[y * stride + 100 * n : y * stride + 100 * n + 3], BLUE)))
        self.assertLess(first_purple, first_blue)

    def test_the_joined_picture_is_as_tall_as_both_pieces_together_and_not_stretched(self):
        # pieces: 55 pt (page 2) + 130 pt (page 3), plus a small margin each; the picture is 480 pt wide
        pix = self.pix(4)
        zoom = pix.width / (480 + 2 * 3)  # width = picture width + 2 margins
        expected_height = (55 + 130 + 4 * 3) * zoom
        self.assertAlmostEqual(pix.height, expected_height, delta=0.06 * expected_height)

    def test_the_next_question_after_a_joined_one_is_clean(self):
        colours = colours_in(self.pix(5))
        self.assertGreater(count_close(colours, RED), 0)
        self.assertEqual(count_close(colours, BLUE), 0)  # the blue top piece belongs to question 4 only
        self.assertEqual(count_close(colours, PURPLE), 0)

    def test_pictures_have_the_same_proportions_as_on_the_page(self):
        pix = self.pix(1)  # 480 x 190 pt picture + margins
        self.assertAlmostEqual(pix.width / pix.height, (480 + 6) / (190 + 6), delta=0.08)

    def test_the_picture_is_not_wider_than_the_limit(self):
        for serial in range(1, 7):
            self.assertLessEqual(self.pix(serial).width, 1200)


class MatchingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.pdf = Path(self.tmp.name) / "t.pdf"
        pages = [
            {"labels": [(70, 1, "9700_s20_qp_11", 12), (300, 2, "9700_s20_qp_12", 13)], "pictures": [(80, 90, 560, 280, RED), (80, 320, 560, 500, BLUE)]},
            {"labels": [(70, 3, "9700_w20_qp_11", 14), (300, 4, "9700_w20_qp_12", 15)], "pictures": [(80, 90, 560, 280, ORANGE), (80, 320, 560, 500, PURPLE)]},
            {"labels": [(70, 5, "9700_m19_qp_12", 16)], "pictures": [(80, 90, 560, 280, RED)]},
        ]
        make_pdf(self.pdf, pages)

    def build(self, rows):
        return mp.build_pack(self.pdf, key_for(rows), "3 Test", "AS", fmt="png")

    def test_a_question_with_no_answer_is_reported_and_left_out_never_guessed(self):
        built = self.build([(1, "9700_s20_qp_11", 12, "A"), (2, "9700_s20_qp_12", 13, "B"), (4, "9700_w20_qp_12", 15, "D"), (5, "9700_m19_qp_12", 16, "A")])
        self.assertEqual([q["serial"] for q in built.questions], [1, 2, 4, 5])
        self.assertEqual(len([p for p in built.problems if "NO ANSWER" in p and "serial 3" in p]), 1)

    def test_a_mismatch_between_label_and_answer_file_is_reported_and_left_out(self):
        built = self.build([(1, "9700_s20_qp_11", 12, "A"), (2, "9700_s20_qp_12", 99, "B"), (3, "9700_w20_qp_11", 14, "C"), (4, "9700_w19_qp_12", 15, "D"), (5, "9700_m19_qp_12", 16, "A")])
        self.assertEqual([q["serial"] for q in built.questions], [1, 3, 5])
        problems = " | ".join(built.problems)
        self.assertIn("serial 2", problems)
        self.assertIn("MISMATCH", problems)
        self.assertIn("serial 4", problems)

    def test_answer_under_a_different_serial_is_a_mismatch_not_a_match(self):
        # the right paper + question exists in the key, but under serial 99: the label says serial 2, so it is NOT used
        built = self.build([(1, "9700_s20_qp_11", 12, "A"), (99, "9700_s20_qp_12", 13, "B"), (3, "9700_w20_qp_11", 14, "C"), (4, "9700_w20_qp_12", 15, "D"), (5, "9700_m19_qp_12", 16, "A")])
        self.assertNotIn(2, [q["serial"] for q in built.questions])
        self.assertTrue(any("serial 2" in p and "NO ANSWER" in p and "serial 99" in p for p in built.problems))

    def test_conflicting_answer_rows_leave_the_question_out(self):
        built = self.build([(1, "9700_s20_qp_11", 12, "A"), (2, "9700_s20_qp_12", 13, "B"), (2, "9700_s20_qp_12", 13, "C"), (3, "9700_w20_qp_11", 14, "C"), (4, "9700_w20_qp_12", 15, "D"), (5, "9700_m19_qp_12", 16, "A")])
        self.assertNotIn(2, [q["serial"] for q in built.questions])
        self.assertTrue(any("serial 2" in p and "conflicting" in p for p in built.problems))

    def test_a_label_without_a_question_number_is_reported(self):
        pdf = Path(self.tmp.name) / "noq.pdf"
        doc = pymupdf.open()
        for n in range(4):
            page = doc.new_page(width=PAGE_W, height=PAGE_H)
            page.insert_image(pymupdf.Rect(14, 14, 223, 30), stream=png(GREY_LOGO, 100, 60), keep_proportion=False)
            page.insert_text((65, 79), f"{n + 1}. 9700_s20_qp_11", fontsize=8)  # no "Q: n"
            page.insert_image(pymupdf.Rect(80, 90, 560, 280), stream=png(RED, 200, 80), keep_proportion=False)
        doc.save(pdf)
        built = mp.build_pack(pdf, key_for([(1, "9700_s20_qp_11", 1, "A")]), "3 Test", "AS", fmt="png")
        self.assertEqual(built.questions, [])
        self.assertTrue(any("question number" in p for p in built.problems))

    def test_the_same_serial_twice_in_the_pdf_leaves_both_out(self):
        pdf = Path(self.tmp.name) / "dup.pdf"
        make_pdf(pdf, [{"labels": [(70, 1, "9700_s20_qp_11", 12), (300, 1, "9700_s20_qp_11", 12)], "pictures": [(80, 90, 560, 280, RED), (80, 320, 560, 500, BLUE)]}] * 3)
        built = mp.build_pack(pdf, key_for([(1, "9700_s20_qp_11", 12, "A")]), "3 Test", "AS", fmt="png")
        self.assertEqual(built.questions, [])
        self.assertTrue(any("more than once" in p for p in built.problems))

    def test_a_label_with_no_picture_is_reported(self):
        pdf = Path(self.tmp.name) / "nopic.pdf"
        filler = lambda n: {"labels": [(70, n, "9700_s20_qp_11", n)], "pictures": [(80, 90, 560, 280, BLUE)]}  # noqa: E731
        make_pdf(pdf, [{"labels": [(70, 1, "9700_s20_qp_11", 12), (300, 2, "9700_s20_qp_12", 13)], "pictures": [(80, 90, 560, 280, RED)]}, filler(20), filler(21)])
        built = mp.build_pack(pdf, key_for([(1, "9700_s20_qp_11", 12, "A"), (2, "9700_s20_qp_12", 13, "B")]), "3 Test", "AS", fmt="png")
        self.assertEqual([q["serial"] for q in built.questions], [1])
        self.assertTrue(any("serial 2" in p and "no picture" in p for p in built.problems))


class CommandLineTests(unittest.TestCase):
    def test_end_to_end_writes_the_pack_and_refuses_the_project_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            pdf = tmp_path / "Topic - Enzymes.pdf"
            answers = tmp_path / "answers.pdf"
            out = tmp_path / "out"
            pages = []
            for n in range(4):
                pages.append({"labels": [(70, 10 + n, "9700_s20_qp_11", 1 + n)], "pictures": [(80, 90, 560, 280, RED)]})
            doc = pymupdf.open()
            first = doc.new_page(width=PAGE_W, height=PAGE_H)
            first.insert_text((65, 140), "Chapter 3", fontsize=14)
            first.insert_text((65, 190), "Enzymes", fontsize=14)
            doc.save(tmp_path / "front.pdf")
            make_pdf(pdf, pages)
            # a PDF whose first page holds the chapter heading
            merged = pymupdf.open()
            merged.insert_pdf(pymupdf.open(tmp_path / "front.pdf"))
            merged.insert_pdf(pymupdf.open(pdf))
            merged.save(pdf := tmp_path / "Topic - Enzymes 2.pdf")
            ans = pymupdf.open()
            page = ans.new_page()
            page.insert_text((72, 100), "10 9700_s20_qp_11 \n1 A \n11 9700_s20_qp_11 \n2 B \n12 9700_s20_qp_11 \n3 C \n13 9700_s20_qp_11 \n4 D ".replace(" \n", "\n"), fontsize=9)
            ans.save(answers)

            code = mp.main(["--pdf", str(pdf), "--answers", str(answers), "--out", str(out), "--format", "jpeg", "--seed", "1"])
            self.assertEqual(code, 0)
            pack_file = next(out.glob("*.pack.json"))
            pack = json.loads(pack_file.read_text(encoding="utf-8"))
            self.assertEqual(pack["format"], "picture-mcq-pack")
            self.assertEqual(pack["version"], 1)
            self.assertEqual([q["answer"] for q in pack["questions"]], ["A", "B", "C", "D"])
            self.assertEqual({q["topic"] for q in pack["questions"]}, {"3 Enzymes"})
            self.assertEqual({q["level"] for q in pack["questions"]}, {"AS"})
            self.assertTrue(all(q["image_base64"] and q["image_type"] == "image/jpeg" for q in pack["questions"]))
            self.assertEqual(len(list((out / "images").iterdir())), 4)
            self.assertIn("No problems found.", (out / "report.txt").read_text(encoding="utf-8"))
            self.assertTrue((out / "review-sample.html").exists() and (out / "review-all.html").exists())

            inside = mp.PROJECT_ROOT / "tmp-should-not-be-made"
            self.assertEqual(mp.main(["--pdf", str(pdf), "--answers", str(answers), "--out", str(inside)]), 2)
            self.assertFalse(inside.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
