// Which question types a student can actually ANSWER in the test screen right now.
//
// The question bank can hold more types than the student screens understand (fill_blank and match were added on the teacher side
// first). A student must never be shown a question they cannot answer, so the catalogue counts (lib/student/catalog.ts) and
// starting a test (lib/student/attempts.ts) only look at these types.
//
// "fill_blank" and "match" are listed now that TestForm, the results page and saveAnswer can handle them.
//
// "pic_mcq" (picture multiple choice: the question is a picture, the student taps A, B, C or D) is listed because TestForm, the
// results page and saveAnswer handle it.
//
// STUDENT CODE: this file must never read the marking scheme table.
export const STUDENT_UI_TYPES: readonly string[] = ["long", "short", "mcq", "fill_blank", "match", "pic_mcq"];
