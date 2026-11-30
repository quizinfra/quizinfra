// src/schema/v2/quiz.js
// Everything the bundle needs to know about schema version 2: its
// SchemaVersion instance and the v1 -> v2 migration hop. v2 = v1 plus
// two bags and two question fields:
//
//   tags                    stringBag      string -> string of arbitrary
//                                          user metadata
//   variants                variantBag     the variant registry: variant
//                                          name -> array of
//                                          `variantQuestion` records
//                                          (the third table below)
//   questions[].id          maybeInteger   stable question identity
//   questions[].deleted     maybeBoolean   soft-delete tombstone
//
// THE QUESTIONS ARRAY IS A LOG. It is the source of truth for a quiz's
// questions: appends only, never reordered, and deleting a question is a
// `deleted` tombstone rather than a splice — the question stays in the
// log and keeps its id, so restoring it is flipping the flag back.
// A variant is a *projection* of that log: an ordered array of records,
// each pointing at a question by `id` and carrying that question's
// option order for this variant. Array order IS presentation order, and
// the array (not the log) is authoritative on membership: it says which
// questions this printed form contains. The main, unvariant view is
// stored nowhere — it is derived from the live log, in log order, with
// canonical options. Ordering is therefore a variant-only concern, which
// is exactly why the log never needs a reorder operation.
//
// That shape is what keeps the model normalized and the writes single-
// object: deleting a question is one flag on one object (no variant is
// touched, no index anywhere needs decrementing), creating or
// regenerating a variant is one write to one registry entry, and
// restoring a question is a flag flip that leaves every variant's
// shuffle intact because the shuffle lives only in the variant.
//
// Like every array in this data model these carry NO cardinality or
// referential constraint: a variant may leave live questions out (so a
// future retake subset is representable today), may reference an id the
// log does not contain, and may reference one id twice. The render pass
// skips a record whose id resolves to nothing or to a tombstone, and
// whether the variants are "in parity" with the log is an app-level
// check with app-level UX (a variant goes stale visibly when questions
// are appended; the teacher decides how it catches up), never a schema
// one — the same rule 5 policy that lets `answers` be any length.
//
// `id` and `deleted` are engine.js "maybe" kinds: normalize leaves them
// ABSENT instead of fabricating a default, because a fabricated `id: 0`
// would collide every un-minted question onto one identity (and every
// reference to 0 would then resolve to the wrong question), and a
// fabricated `deleted: false` would silently rewrite "no opinion
// recorded" as "this one is live". Absent `deleted` means live. Absent
// `id` means a file that never minted an identity, which the app assigns
// on load (never by trusting array position — a hand-edited file can
// have gaps). Ids are quiz-local; they are not foreign keys into a
// future question bank, which will mint its own global ones.
//
// migrateV1ToV2 mints `id: index` for every legacy question: a v1 file
// has never reordered or deleted from its array, so position is a sound
// initial identity, and normalize at v1 drops any `id` a hand-stamped
// v1 file carries (v1 declares no such field), so the mint is
// unconditional and the ids come out dense.
//
// Because schema changes are additive-only, v2 states only its
// difference and *extends* the frozen v1 tables (via VERSION_1.shape)
// rather than re-declaring them — the direction v1 permits (downward
// dependencies only: v2 reads v1, never the other way). The question
// table is the one table v2 must *copy* rather than share: it gains the
// two log fields, so it is a spread of v1's rather than the same object.
// The engine derives both validation and default-filling from the
// tables, exactly as for v1: `tags`, `variants` and the stamp may be
// absent (normalize supplies the empty bags, and fills each present
// variant record's absent `answerOrder` with the canonical empty order);
// a missing stamp means the file was never claimed as v2 anyway. Present
// fields — every bag value included — must be type-correct, and unknown
// properties are ignored.

import { SchemaVersion } from "../engine.js";
import { VERSION_1 } from "../v1/quiz.js";

export const VERSION_2 = new SchemaVersion(2, {
  quiz: { ...VERSION_1.shape.quiz, tags: "stringBag", variants: "variantBag" },
  question: {
    ...VERSION_1.shape.question,
    id: "maybeInteger",
    deleted: "maybeBoolean",
  },
  // One entry of one variant's array: a reference into the question log
  // plus the option order this variant presents that question with. The
  // record carries no question *content* — text, options and key are
  // read from the log by id — so editing a question edits every variant
  // that references it, for free.
  variantQuestion: {
    id: "maybeInteger", // no default: a guessed id would silently point at the wrong question
    answerOrder: "integerArray", // absent/empty = the canonical option order
  },
});

/**
 * v1 -> v2. Two optional bags added (`tags` and the `variants`
 * registry), and every question gains a stable `id` minted from its
 * position (v1 never reordered or deleted from the array, so position is
 * a sound initial identity). `deleted` is deliberately left absent —
 * absent means live, and writing `deleted: false` a hundred times would
 * be noise that also claims more than the legacy file ever said. Every
 * other field passes through unchanged and the stamp moves to
 * schemaVersion 2.
 *
 * The input is assumed to have passed v1 validation already (the
 * pipeline guarantees that); the output is built from a whitelist of
 * fields rather than spreading, so a stray `schemaVersion: 1` re-stamp
 * on a legacy file cannot leak into the v2 document. Pure: never
 * mutates its input (verified in tests/unit/migrations.test.ts).
 * @param {object} quiz a validated version-1 document
 */
export function migrateV1ToV2(quiz) {
  return {
    schemaVersion: 2,
    title: quiz.title,
    teacherName: quiz.teacherName,
    instructions: quiz.instructions,
    date: quiz.date,
    tags: {},
    variants: {},
    questions: quiz.questions.map((question, index) => ({
      text: question.text,
      answers: [...question.answers],
      correctAnswers: [...question.correctAnswers],
      explanation: question.explanation,
      id: index,
    })),
  };
}
