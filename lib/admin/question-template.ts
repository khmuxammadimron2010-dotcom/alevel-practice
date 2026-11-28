// The downloadable CSV template: the right header plus one example of each question type.
// A test checks that this template passes our own validation, so it can never go stale.
//
// The "subject" column is OPTIONAL: the admin picks the subject on the upload page, so the
// examples leave it empty. (If it is filled in, it must match the chosen subject.)
import { toCsv } from "./csv";

const HEADER = [
  "subject",
  "topic",
  "level",
  "type",
  "question",
  "max_marks",
  "marking_scheme",
  "options",
  "correct_answer",
  "blanks",
  "items",
];

const EXAMPLES: string[][] = [
  // long: marking_scheme = one scheme point per line (one mark each)
  [
    "",
    "Motion",
    "AS",
    "long",
    "Define acceleration and state its SI unit.",
    "2",
    "Acceleration is the rate of change of velocity\nThe SI unit is metre per second squared (m s^-2)",
    "",
    "",
    "",
    "",
  ],
  // short: correct_answer = the accepted answer(s); several accepted spellings go on separate lines
  ["", "Motion", "AS", "short", "What is the SI unit of force?", "1", "", "", "newton\nN", "", ""],
  // mcq: options = one per line; correct_answer = the letter (A, B, C...) or the exact option text
  [
    "",
    "Motion",
    "A2",
    "mcq",
    "Which of these quantities is a vector?",
    "1",
    "",
    "Speed\nDistance\nVelocity\nMass",
    "C",
    "",
    "",
  ],
  // A new topic is created automatically the first time it appears.
  ["", "Forces", "AS", "short", "What is the SI unit of pressure?", "1", "", "", "pascal\nPa", "", ""],
  // fill_blank: put {{1}}, {{2}}... in the question; blanks = one line per blank, alternatives separated by |, optional " @2" = that blank's marks (default 1)
  [
    "",
    "Forces",
    "AS",
    "fill_blank",
    "Pressure is measured in {{1}} and force in {{2}}.",
    "2",
    "",
    "",
    "",
    "pascal|Pa\nnewton|N",
    "",
  ],
  // match: items = the numbered left-hand items; options = the lettered choices; correct_answer = one line per item like 1=B (optional " @2" = marks)
  [
    "",
    "Forces",
    "AS",
    "match",
    "Match each quantity to its SI unit.",
    "3",
    "",
    "newton\njoule\nwatt\npascal",
    "1=A\n2=B\n3=D",
    "",
    "Force\nEnergy\nPressure",
  ],
];

/** UTF-8 BOM first so Excel opens accents and symbols correctly. */
export function buildTemplateCsv(): string {
  return "﻿" + toCsv([HEADER, ...EXAMPLES]);
}
