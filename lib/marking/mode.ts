// Who marks finished tests.
//
//   "teacher" (the default): nothing is marked automatically. A finished test waits (status 'queued') until a teacher
//                            of its subject has checked every answer. The AI worker does not start.
//   "auto" (MARKING_MODE=auto): the earlier behaviour: code marks MCQ / short / gaps / match at Finish and the AI
//                            worker marks written answers.
//
// Read on every call, so a test can switch it.
export function teachersMarkEverything(): boolean {
  return process.env.MARKING_MODE !== "auto";
}
