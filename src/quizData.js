// src/quizData.js
// Pure helpers for building and serialising quiz data. No DOM access –
// safe to unit-test. Version detection, validation and migration live
// in ./schema/ (the import pipeline); this module keeps the *writing*
// side: assembling a payload from inputs and serialising it with the
// WRITTEN_VERSION stamp on (the release knob in src/schema/current.js).

import { getVersionOrThrow, WRITTEN_VERSION } from "./schema/index.js";

/**
 * @typedef {Object} Question
 * @property {string} text
 * @property {string[]} answers            // any length (the editor shows 4 rows)
 * @property {boolean[]} correctAnswers   // any length, parallel to answers
 * @property {string} explanation
 * @property {number} [id]                 // stable identity within this
 *                                        // quiz's log (v2+); absent means
 *                                        // never minted — the app assigns
 *                                        // one on load, never from array
 *                                        // position (a hand-edited log can
 *                                        // have gaps; see nextQuestionId)
 * @property {boolean} [deleted]           // soft-delete tombstone (v2+);
 *                                        // absent means live
 */

/**
 * @typedef {Object} VariantQuestion
 * @property {number} [id]                 // reference into the question
 *                                        // log's stable ids; a reference
 *                                        // that resolves to nothing (or
 *                                        // to a tombstone) is skipped at
 *                                        // render time, never a schema
 *                                        // error
 * @property {number[]} answerOrder        // this variant's option order
 *                                        // for that question; absent or
 *                                        // empty means the canonical order
 */

/**
 * @typedef {Object} QuizData
 * @property {number} schemaVersion        // stamped by serializeQuiz
 * @property {string} title
 * @property {string} teacherName
 * @property {string} instructions
 * @property {string} date
 * @property {Object<string,string>} tags  // arbitrary string->string metadata (v2+)
 * @property {Object<string,VariantQuestion[]>} variants // the variant
 *                                        // registry: named printed forms
 *                                        // of one quiz (v2+). Each array
 *                                        // is one variant; its order IS
 *                                        // the presentation order, and it
 *                                        // is authoritative on which
 *                                        // questions the form contains.
 * @property {Question[]} questions        // append-only source-of-truth
 *                                        // log: never reordered, deletion
 *                                        // is a `deleted` tombstone (v2+)
 */

/**
 * Build the payload object from UI elements.
 * The function is pure – callers pass the DOM nodes they want to read.
 * `tags` and `variants` are bags carried by the caller (the app keeps
 * them as pass-through data until editors exist); callers that have no
 * bag state pass nothing and get empty bags (serializeQuiz and the
 * schema then guarantee the fields exist on every written file).
 */
export function buildQuizPayload(
  titleEl,
  teacherEl,
  instrEl,
  dateEl,
  questions,
  tags,
  variants
) {
  return {
    title: titleEl.value,
    teacherName: teacherEl.value,
    instructions: instrEl.value,
    date: dateEl.value,
    tags: tags || {},
    variants: variants || {},
    questions,
  };
}

/**
 * The id to mint for the next question appended to the log: one more
 * than the highest id the log already carries, or 0 for an empty log.
 *
 * This max-scans rather than trusting the last array item: questions
 * are appended, but a hand-edited (or partially imported) file can
 * arrive with gaps or out-of-order ids, and reusing an id would merge
 * two questions in every variant that references it. The scan is the
 * price of correctness for a log this small.
 * @param {Question[]} questions the current question log
 */
export function nextQuestionId(questions) {
  let max = -1;
  for (const question of questions) {
    if (Number.isInteger(question.id) && question.id > max) max = question.id;
  }
  return max + 1;
}

/**
 * Serialise a QuizData object to its JSON wire form. The file is
 * written at WRITTEN_VERSION (not necessarily CURRENT_VERSION): the
 * payload is run through that version's normalize, so it contains
 * exactly the fields the written version knows — nothing a newer,
 * unreleased version has learned can leak onto disk, and any stale
 * stamp is replaced by a fresh one at the front. Files this app writes
 * are therefore always self-describing and always valid *as* the
 * version they claim to be.
 */
export function serializeQuiz(data) {
  const filled = getVersionOrThrow(WRITTEN_VERSION).normalize(data);
  // Strip any stamp normalize carried through *before* adding the
  // fresh one: spreading over an existing `schemaVersion` key would
  // keep the old value (and its original position in the object).
  delete filled.schemaVersion;
  return JSON.stringify({ schemaVersion: WRITTEN_VERSION, ...filled });
}
