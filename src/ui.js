// src/ui.js
// UI glue that uses the pure helpers from quizData.js.

/**
 * Simple wrapper around `alert` so tests can spy on a stable function.
 * It does not change runtime behaviour.
 */
export function notify(msg) {
  alert(msg);
}
// Functions are exported for testing and also attached to window
// so the inline onclick attributes in index.html keep working.

import { buildQuizPayload, serializeQuiz, nextQuestionId } from "./quizData.js";
import {
  importQuiz,
  getVersionOrThrow,
  CURRENT_VERSION,
  QuizImportError,
  UnsupportedSchemaVersionError,
} from "./schema/index.js";
import { t, getLocale, initI18n, mountLanguageSwitcher, onLocaleChange } from "./i18n/index.js";
import { createKeyedTable } from "./keyedTable.js";

// The question log: append-only source of truth. Nothing in this file
// ever reorders it, splices it, or renumbers it; a question is created
// once, gets a stable `id` at append time, and is retired by a `deleted`
// tombstone (restorable from the trash panel).
let questions = [];

// UI-only policy: the editor always shows this many answer option rows
// for a newly added question. The data model places NO cardinality
// constraint on answers/correctAnswers (any length imports fine);
// per-question add/remove of options is a future UI workstream. Until
// then this constant is the only place the four-option layout lives.
const ANSWER_ROWS_PER_QUESTION = 4;

// The v2 `tags` bag (string -> string metadata), edited from the tags
// section below the Date field: one Key/Value row per entry. The rows
// the teacher sees are the ground truth while editing — getQuizData()
// re-reads them before building any payload — and `tags` is their last
// synced snapshot, used to (re)render the table from data (import, save
// load, locale switch). A row whose Key is still empty is not a tag
// yet: it is skipped on collect and never flagged as a duplicate; the
// one illegal state a bag can hold — the same non-empty Key twice — is
// flagged in place (red row + #tagsError) but never silently repaired.
// The spread-copy in setQuizData keeps a parsed "__proto__" key ordinary
// data (spread defines own properties, never triggering the setter).
let tags = {};

// The v2 `variants` registry (named printed forms of one quiz: each
// entry is an array of {id, answerOrder} records pointing into the
// question log; array order IS presentation order). It is EDITED from
// here (the variants section), but only through operations that keep the
// data-model contract: the log is append-only (deleting a question is a
// `deleted` tombstone, never a splice), and shuffling is a variant-only
// concern — no operation ever reorders or permutes the log itself.
// Every write goes through replaceVariant/dropVariant.
//
// The registry has one invariant, maintained here rather than by the
// schema (rule 5: no referential constraints): every LIVE question is
// referenced by every variant. The printed forms therefore differ only
// in ORDER, which is what lets them be compared column for column — a
// per-variant answer sheet or CSV is only well-formed if every form has
// every question. So the operations that grow the live set propagate
// (addQuestion, restoreQuestion), and the one that shrinks it does not
// (removeQuestion leaves each variant's reference in place, skipped at
// render, which is what lets a restore bring the question back where it
// was).
// (With WRITTEN_VERSION behind the reader the registry cannot persist
// yet; the pass-through keeps it alive in memory for the day the writer
// catches up.)
let variants = {};

// Which printed form the editor and the document generators are
// presenting: null is the log view (live questions, log order,
// canonical options), any other value is a registry key. The active
// view is never persisted — like the trash panel it is ephemeral UI
// state, and "the main view" is derived rather than stored.
let activeVariant = null;

// Whether the trash panel (soft-deleted questions, with restore)
// is open. Ephemeral like activeVariant, and mutually exclusive with
// it: the trash is a property of the log, so opening it takes you out
// of any variant, and activating a variant closes it.
let trashOpen = false;

// DOM ids of the variants section; the render is null-tolerant so
// partial DOMs in component tests keep working. The trash toggle is
// deliberately not here: it is a property of the log rather than of the
// variants, so it sits with the other log-level buttons and
// renderTrashToggle() looks it up on its own.
const VARIANT_DOM_IDS = [
  "variantsSection",
  "variantName",
  "variantShuffleQuestions",
  "variantShuffleAnswers",
  "variantsTable",
];

function variantsElements() {
  const found = {};
  let any = false;
  for (const id of VARIANT_DOM_IDS) {
    found[id] = document.getElementById(id);
    if (found[id]) any = true;
  }
  return any ? found : null;
}

function hasVariant(name) {
  return Object.prototype.hasOwnProperty.call(variants, name);
}

const VARIANT_NAME_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * The create form's suggested name: the first free single letter
 * (A, B, C…), then A2, B2… once the alphabet is exhausted.
 */
function suggestVariantName() {
  for (const letter of VARIANT_NAME_LETTERS) {
    if (!hasVariant(letter)) return letter;
  }
  for (const letter of VARIANT_NAME_LETTERS) {
    const name = letter + "2";
    if (!hasVariant(name)) return name;
  }
  return "";
}

/** Live questions, in log order: the log view's presentation. */
function liveQuestions() {
  return questions.filter(q => q.deleted !== true);
}

/** Tombstoned questions, in log order: the trash panel's contents. */
function deadQuestions() {
  return questions.filter(q => q.deleted === true);
}

/** The registry entry for `name`, or undefined (never the prototype). */
function variantRecords(name) {
  return hasVariant(name) ? variants[name] : undefined;
}

/** Whether this record carries its own option order (vs the canonical). */
function answersShuffledIn(record) {
  return Array.isArray(record.answerOrder) && record.answerOrder.length > 0;
}

/**
 * A question's option display order in a variant: the positions named
 * by answerOrder (valid ones, deduplicated) first, then any canonical
 * index it failed to name. A malformed or stale row can therefore
 * never hide an option or crash the render; an absent/empty row means
 * the canonical order. Returns canonical indices for canonical rows.
 */
function displayOrderFor(question, record) {
  const n = answerCount(question);
  const row = record.answerOrder;
  if (!Array.isArray(row) || row.length === 0) {
    return Array.from({ length: n }, (_, i) => i);
  }
  const used = new Set();
  const order = [];
  for (const i of row) {
    if (Number.isInteger(i) && i >= 0 && i < n && !used.has(i)) {
      used.add(i);
      order.push(i);
    }
  }
  for (let i = 0; i < n; i++) {
    if (!used.has(i)) order.push(i);
  }
  return order;
}

/** Canonical option order? (Absent, empty, or literally [0..n-1].) */
function isCanonicalOrder(question, record) {
  const order = displayOrderFor(question, record);
  return order.every((i, pos) => i === pos);
}

function answerCount(question) {
  return Array.isArray(question.answers) ? question.answers.length : 0;
}

/**
 * Are the questions this variant presents in log order? Derived from
 * the data rather than stored (the registry carries no "is shuffled"
 * flag — see the schema's "build an index, don't persist a cursor"
 * policy), and tolerant of duplicate and dangling references, which
 * the schema deliberately allows.
 */
function presentsInLogOrder(records) {
  const position = new Map();
  liveQuestions().forEach((question, index) => {
    if (!position.has(question.id)) position.set(question.id, index);
  });
  const seen = new Set();
  let last = -1;
  for (const record of records) {
    if (!Number.isInteger(record.id) || !position.has(record.id)) continue;
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const index = position.get(record.id);
    if (index < last) return false;
    last = index;
  }
  return true;
}

/** The variant's question-order setting, as its data actually reads. */
function questionsShuffledInVariant(name) {
  const records = variantRecords(name);
  return Array.isArray(records) ? !presentsInLogOrder(records) : false;
}

/**
 * Is there anything for the re-shuffle button to re-roll? The same
 * derivation the two setting columns use, so a disabled button always
 * agrees with what its own row displays.
 */
function canReshuffle(name) {
  const records = variantRecords(name);
  if (!Array.isArray(records) || records.length === 0) return false;
  return !presentsInLogOrder(records) || answersShuffledInVariant(name);
}

/** The variant's option-order setting. Only records that resolve to a
 * live question count, so a stale row on a tombstone cannot claim a
 * setting the teacher is nowhere able to see.
 */
function answersShuffledInVariant(name) {
  const records = variantRecords(name);
  if (!Array.isArray(records)) return false;
  for (const record of records) {
    const question = Number.isInteger(record.id) ? findQuestion(record.id) : undefined;
    if (question !== undefined && question.deleted !== true) {
      if (answersShuffledIn(record) && !isCanonicalOrder(question, record)) return true;
    }
  }
  return false;
}

/** Fisher-Yates, in place (the app's only shuffle primitive). */
function fisherYates(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

/** A fresh option order for `question`: a shuffled [0..n-1]. */
function shuffledAnswerOrder(question) {
  return fisherYates(Array.from({ length: answerCount(question) }, (_, i) => i));
}

/** Rebuild the registry with `name` replaced (fromEntries: a parsed
 * "__proto__" variant name must stay inert own data, never a setter). */
function replaceVariant(name, records) {
  variants = Object.fromEntries([
    ...Object.keys(variants).map(key => [key, key === name ? records : variants[key]]),
    ...(hasVariant(name) ? [] : [[name, records]]),
  ]);
}

/** Rebuild the registry without `name`. */
function dropVariant(name) {
  variants = Object.fromEntries(
    Object.keys(variants).filter(key => key !== name).map(key => [key, variants[key]])
  );
}

/** Does this variant already present `id`? */
function referencesId(records, id) {
  return records.some(record => record !== null && record.id === id);
}

/**
 * Propagate a question into every variant, which is how the registry's
 * one invariant (every live question referenced by every variant) is
 * kept. Two rules, both derived from what the variant's own data says it
 * is rather than from a stored flag:
 * - a variant that presents its questions in log order is the log, so
 *   the newcomer belongs at its end;
 * - a variant that reordered anything gets a uniform random slot, which
 *   is what its own setting promises, and appending would otherwise leak
 *   "the last N questions are the new ones" to anyone comparing forms.
 * A variant that already references it is left byte-identical, which is
 * what makes restoring a tombstone put the question back where it was.
 * The option order follows the same rule: a variant that shuffles
 * options gives the newcomer a fresh order of its own.
 */
function insertIntoVariants(question) {
  for (const name of Object.keys(variants)) {
    const records = variantRecords(name);
    if (!Array.isArray(records) || referencesId(records, question.id)) continue;
    const record = { id: question.id };
    if (answersShuffledInVariant(name)) record.answerOrder = shuffledAnswerOrder(question);
    const next = [...records];
    const where = presentsInLogOrder(records)
      ? next.length
      : Math.floor(Math.random() * (next.length + 1));
    next.splice(where, 0, record);
    replaceVariant(name, next);
  }
}

function findQuestion(id) {
  return questions.find(q => q.id === id);
}

/** The log view: every live question in log order, options canonical. */
function logView() {
  return liveQuestions().map(question => ({
    record: {},
    question,
    display: Array.from({ length: answerCount(question) }, (_, i) => i),
  }));
}

/**
 * One printed form's view: its records in registry order, each with its
 * options in that form's own order. A hand-written entry may still
 * reference an id the log does not contain (the schema allows it); the
 * record renders nothing and is left alone.
 */
function viewFromRecords(records) {
  const view = [];
  for (const record of records) {
    const question = Number.isInteger(record.id) ? findQuestion(record.id) : undefined;
    // Skip records pointing at nothing (dangling) or at a tombstone:
    // the reference stays in the variant, so restoring the question
    // resurrects it here with its shuffle intact.
    if (question === undefined || question.deleted === true) continue;
    view.push({ record, question, display: displayOrderFor(question, record) });
  }
  return view;
}

/**
 * The view the editor and the document generators present: an array of
 * {record, question, display} (display = option display order,
 * canonical for the log view).
 */
function quizView() {
  if (activeVariant === null) return logView();
  const records = variantRecords(activeVariant);
  return Array.isArray(records) ? viewFromRecords(records) : [];
}

/**
 * Lowercase filename fragment: every character a filesystem or a
 * download manager may dislike collapses into a single underscore, and
 * the edges are trimmed so a name like " My Quiz " cannot produce a
 * file that starts or ends with separators.
 */
function fileSlug(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Download-name suffix for the active variant, so printing B before A
 * cannot hand out mislabelled files. Only the *printed* artifacts are
 * per-variant; an export is always the whole document. */
function variantFileSuffix() {
  return activeVariant === null ? "" : "_" + fileSlug(activeVariant);
}


export function getQuizData() {
  // The committed `tags`/`variants` module state is the ground truth:
  // it changes only when the teacher commits a create or a delete, so a
  // half-typed create row never leaks into a save or an export.
  return buildQuizPayload(
    document.getElementById("quizTitle"),
    document.getElementById("teacherName"),
    document.getElementById("instructions"),
    document.getElementById("quizDate"),
    questions,
    tags,
    variants
  );
}

export function setQuizData(data) {
  // Populate the UI fields.
  document.getElementById("quizTitle").value = data.title || "";
  document.getElementById("teacherName").value = data.teacherName || "";
  document.getElementById("instructions").value = data.instructions || "";
  document.getElementById("quizDate").value = data.date || "";
  // The tag bag renders into the Key/Value table; a spread-copy keeps a
  // parsed "__proto__" key as ordinary own-property data.
  tags = data.tags ? { ...data.tags } : {};
  renderTagsSection();
  variants = data.variants ? { ...data.variants } : {};
  // UI‑only flags – they will be cleared after loading a new document.
  trashOpen = !!data.trashOpen;

  // Clone the questions array to avoid mutating the input data.
  questions = data.questions ? data.questions.map(q => ({ ...q })) : [];

  // Assign stable IDs to any question that lacks one.
  let nextId = nextQuestionId(questions);
  for (const q of questions) {
    if (!Number.isInteger(q.id)) {
      q.id = nextId++;
    }
  }

  // Loading a new quiz resets the transient view state.
  activeVariant = null;
  trashOpen = false;
}

export function addQuestion() {
  // Field names and their non-option defaults come from the schema's
  // current shape table (the same table the normalizer fills sparse
  // questions from); the editor's fixed option rows are the UI policy
  // layered on top.
  const question = getVersionOrThrow(CURRENT_VERSION).blankQuestion();
  question.answers = Array.from({ length: ANSWER_ROWS_PER_QUESTION }, () => "");
  question.correctAnswers = Array.from({ length: ANSWER_ROWS_PER_QUESTION }, () => false);
  // The log mints a stable id at append time: blankQuestion()
  // deliberately leaves `id` absent (a "maybe" field), and the mint
  // max-scans the log rather than trusting array position.
  question.id = nextQuestionId(questions);
  questions.push(question);
  // The registry's invariant: a live question belongs in every printed
  // form, so the newcomer is propagated before anything is drawn.
  insertIntoVariants(question);
  // Adding a question is editing the log, and a variant view is a print
  // preview, not the log. Staying there would show the new card at some
  // random position in the middle of a form (or nowhere at all, before
  // this propagation existed), which reads as a broken button; the table
  // makes the way back one click. The toast says where it went.
  const forms = Object.keys(variants).length;
  activeVariant = null;
  trashOpen = false;
  if (forms > 0) {
    notify(t("toast.question_added", { n: questions.length, count: forms }));
  }
  renderQuestions();
}

/**
 * Retire a question from the log: a `deleted` tombstone, never a
 * splice. The question keeps its slot and its id, so every variant's
 * reference and option order survives untouched and restoring it is
 * flipping the flag back.
 */
export function removeQuestion(id) {
  const question = findQuestion(id);
  if (question === undefined) return;
  question.deleted = true;
  renderQuestions();
}

/** Flip the tombstone back; the question reappears wherever it is
 * referenced, with each variant's shuffle intact. A variant that already
 * holds the reference is untouched, so it comes back where it was rather
 * than at the end; one that never received it (created while it was
 * deleted) gets it now, which is what keeps the invariant true.
 */
export function restoreQuestion(id) {
  const question = findQuestion(id);
  if (question === undefined) return;
  // Deleting the key (rather than writing `deleted: false`) returns the
  // question to the log's canonical minimal form: absent means live.
  delete question.deleted;
  insertIntoVariants(question);
  renderQuestions();
}

/** Open the trash panel (a log-level view) or close it again. */
export function toggleTrash() {
  trashOpen = !trashOpen;
  if (trashOpen) activeVariant = null;
  renderQuestions();
}

/**
 * Confirm before an action that destroys work the teacher cannot get
 * back. The app has no dialog infrastructure, so this is the native
 * confirm; with no window (a handler called straight from a test) it
 * proceeds, since there is nobody to ask.
 */
function confirmDiscard(message) {
  if (typeof window === "undefined" || typeof window.confirm !== "function") return true;
  return window.confirm(message) === true;
}

/** Escape characters that have special meaning in HTML attributes or text nodes. */
function escapeHTML(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A value for an inline on* attribute. JSON.stringify gives numbers no
 * quotes and strings JS quotes; escapeHTML then makes those quotes safe
 * inside a double-quoted HTML attribute (the browser decodes them back
 * before evaluating the handler).
 */
function handlerArg(value) {
  return escapeHTML(JSON.stringify(value));
}

/** Parse a card/row template into real nodes and append them. */
function appendHTML(container, html) {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  container.appendChild(template.content);
}

/**
 * Size a textarea to its content: height is reset to "auto" first so
 * the box also shrinks when lines are deleted, then set to the full
 * scroll height. Width is never touched: the layout keeps the box
 * horizontally fixed and long text wraps instead of scrolling sideways.
 * The CSS min-height keeps an empty (or unmeasurable, e.g. detached in
 * tests) box input-sized.
 */
function autoGrow(el) {
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
}

/**
 * One option row, editable in every view. The handler always carries
 * the *canonical* option index rather than the row's position, so an
 * edit lands on the option the teacher is looking at however the
 * variant permutes the rows, and the updater never has to invert a
 * permutation. `sharedHint` is set only where it is worth saying: in a
 * variant the letter on the left is a presentation letter, not the slot
 * the answer key is stored in, so the row says whose option it really
 * is before you can type in it.
 */
function optionRowHTML(question, display, position, idArg, sharedHint) {
  const canonical = display[position];
  const letter = String.fromCharCode(65 + position);
  const value = escapeHTML(question.answers[canonical]);
  const checked = Array.isArray(question.correctAnswers) &&
    question.correctAnswers[canonical] === true
    ? "checked"
    : "";
  const title = sharedHint === null ? "" : ' title="' + escapeHTML(sharedHint) + '"';
  return `
    <div class="answer-row">
      <label${title}>${letter}</label>
      <textarea rows="1" class="field-input" oninput="updateAnswer(${idArg}, ${canonical}, this.value)">${value}</textarea>
      <input type="checkbox" ${checked} onchange="updateCorrectAnswer(${idArg}, ${canonical}, this.checked)">
    </div>`;
}

/** The card header: position (presentation order) plus stable id. */
function cardHeadingHTML(question, position) {
  return `
    <h4>
      <span class="question-heading-text">${t("question.heading", { n: position })}</span>
      <span class="question-id-badge" title="${escapeHTML(t("question.id_tooltip"))}">#${escapeHTML(question.id)}</span>
    </h4>`;
}

/**
 * A question card for the current view. `item.display` is the option
 * order this view presents; `position` is 1-based presentation number.
 */
function questionCard(item, position) {
  const { question, display } = item;
  const idArg = handlerArg(question.id);
  const inVariant = activeVariant !== null;
  // One removal, in every view: a tombstone on the log, which is why it
  // keeps the solid destructive style. There is deliberately no "remove
  // from this form only" button, and it is the registry's one invariant
  // that rules it out — every printed form presents every live question,
  // so the forms differ only in ORDER. That is what lets them be
  // compared, printed and exported side by side, and it is the line
  // between this app (a quiz, several printed forms) and a question bank
  // (a pool, from which different quizzes pick different subsets).
  // The tooltip is the one thing that varies by view: in a form the
  // teacher needs to know the removal reaches every other form too.
  // Both branches are literal t() calls: the build indexes keys by
  // matching a literal first argument, so a computed key would silently
  // miss the flat locale payload and fall back to a runtime lookup.
  const removeTitle = inVariant
    ? t("question.remove_everywhere_tooltip")
    : t("question.remove_tooltip");
  const removeButton = '<button class="btn-danger" title="' +
    escapeHTML(removeTitle) +
    '" onclick="removeQuestion(' + idArg + ')">' +
    t("question.remove") +
    '</button>';
  // Saying "this row is not what it looks like" is only useful where it
  // is untrue: in the log view the letter *is* the stored slot.
  const sharedHint = inVariant ? t("variants.shared_field_hint") : null;
  const fieldId = "question-" + question.id;
  return `
    <div class="question">
      ${cardHeadingHTML(question, position)}
      <div class="question-field">
        <label for="${fieldId}-text">${t("question.text_label")}</label>
        <textarea id="${fieldId}-text" rows="1" class="field-input" oninput="updateQuestionText(${idArg}, this.value)">${escapeHTML(question.text)}</textarea>
      </div>
      ${Array.from({ length: display.length }, (_, position2) =>
        optionRowHTML(question, display, position2, idArg, sharedHint)
      ).join("")}
      <div class="question-field">
        <label for="${fieldId}-explanation">${t("question.explanation_label")}</label>
        <textarea id="${fieldId}-explanation" rows="1" class="field-input" oninput="updateExplanation(${idArg}, this.value)">${escapeHTML(question.explanation ?? "")}</textarea>
      </div>
      ${removeButton}
    </div>`;
}

/**
 * A read-only card for a tombstoned question: enough to recognise what
 * it was before restoring it. Rendering it is the trash panel's job;
 * no other view ever sees these questions. It deliberately does *not*
 * carry the `.question` class: that selector means "a question this quiz
 * presents", and a tombstone is exactly the thing a view must skip.
 */
function trashCard(question, position) {
  const idArg = handlerArg(question.id);
  const options = question.answers
    .map((answer, index) => `<p class="trash-option">${String.fromCharCode(65 + index)}. ${escapeHTML(answer)}${
      question.correctAnswers?.[index] === true ? " " + t("labels.correct") : ""
    }</p>`)
    .join("");
  return `
    <div class="trash-card">
      ${cardHeadingHTML(question, position)}
      <p>${escapeHTML(question.text)}</p>
      ${options}
      <button onclick="restoreQuestion(${idArg})">${t("trash.restore")}</button>
    </div>`;
}

/** The trash panel, appended under the live cards. */
function renderTrashSection(container) {
  const dead = deadQuestions();
  const section = document.createElement("div");
  section.className = "trash-section";
  section.innerHTML = `
    <h4 class="trash-heading">${t("trash.heading", { count: dead.length })}</h4>
    ${dead.length === 0
      ? `<p class="trash-empty">${t("trash.empty")}</p>`
      : dead.map((question, index) => trashCard(question, index + 1)).join("")}`;
  container.appendChild(section);
}

/** The "Main" row: the log view, always available, never deletable. */
function logRowHTML() {
  const active = activeVariant === null;
  const na = `<td class="variant-na">${escapeHTML(t("variants.not_applicable"))}</td>`;
  return `
    <tr${active ? ' class="variant-active"' : ""}>
      <td><button class="variant-name-link" onclick="activateLog()">${t("variants.log_name")}</button></td>
      ${na}
      ${na}
      ${na}
    </tr>`;
}

/**
 * The re-shuffle glyph. Both Action-column buttons in the keyed tables are
 * emoji (🔀 here, ❌ for Delete in the widget), so the two tables read the
 * same; the button still carries a text title/aria-label for screen readers
 * and for the disabled state, which an emoji alone would not convey.
 */
const RESHUFFLE_GLYPH = "\u{1F500}";

/**
 * The registry table is one instance of the shared keyedTable widget: a
 * create row on top (name + the two order checkboxes + Create Variant),
 * and below it a read-only table of the committed forms. The "Main" log
 * row is the widget's fixed head row; every other row is one printed form
 * whose cells are rendered here and whose Delete glyph the widget owns
 * (no inline handler — it reaches every row by document delegation).
 * The two order columns are indicators, not controls: re-rolling a form is
 * an explicit reshuffle button guarded by a confirm, because it silently
 * invalidates anything already printed for that form.
 */
const variantTable = createKeyedTable({
  keyInputId: "variantName",
  createButtonId: "createVariantBtn",
  tableId: "variantsTable",
  errorId: "variantError",
  existingKeys: () => Object.keys(variants),
  // One parameterized string shared with the tags table; the widget stays
  // locale-agnostic and only ever renders what the caller hands it.
  duplicateMessage: name => t("keyed_table.duplicate", { kind: t("variants.kind"), name }),
  // An empty name is not invalid: the create row falls back to the next
  // free letter, so the Create button stays enabled for it.
  isKeyUsable: () => true,
  create: {
    readState() {
      const elements = variantsElements();
      const typed = elements && elements.variantName
        ? elements.variantName.value.trim()
        : "";
      const name = typed || suggestVariantName();
      // Out of free letters, or the name already belongs to a form: there
      // is nothing to create. The button is disabled for a duplicate; this
      // is the same guard for a direct (non-click) call.
      if (name === "" || hasVariant(name)) return null;
      const shuffleQuestionsOn = !elements || !elements.variantShuffleQuestions
        ? true
        : elements.variantShuffleQuestions.checked;
      const shuffleAnswersOn = !elements || !elements.variantShuffleAnswers
        ? true
        : elements.variantShuffleAnswers.checked;
      return { name, shuffleQuestionsOn, shuffleAnswersOn };
    },
    // A new form always starts as a projection of the *live* log: one
    // record per live question, in log order, each with its own option
    // order, then the requested question shuffle applied.
    commit(state) {
      let records = liveQuestions().map(question => {
        const record = { id: question.id };
        if (state.shuffleAnswersOn) record.answerOrder = shuffledAnswerOrder(question);
        return record;
      });
      if (state.shuffleQuestionsOn) records = fisherYates(records);
      replaceVariant(state.name, records);
      activeVariant = state.name;
      trashOpen = false;
      const elements = variantsElements();
      if (elements && elements.variantName) {
        elements.variantName.value = suggestVariantName();
      }
    },
  },
  getRows: () => Object.keys(variants).map(name => ({ name })),
  renderRow(row) {
    if (!Array.isArray(variantRecords(row.name))) {
      return { key: row.name, cells: "", actions: "" };
    }
    const setting = on =>
      `<input type="checkbox" ${on ? "checked" : ""} disabled title="${escapeHTML(t("variants.settings_hint"))}">`;
    const reshuffleHint = escapeHTML(t("variants.reshuffle_tooltip"));
    const nameArg = handlerArg(row.name);
    const reshuffle =
      `<button class="variant-icon-btn variant-reshuffle-btn" title="${reshuffleHint}" aria-label="${reshuffleHint}"${
        canReshuffle(row.name) ? "" : " disabled"
      } onclick="reshuffleVariant(${nameArg})">${RESHUFFLE_GLYPH}</button>`;
    return {
      key: row.name,
      cells:
        `<td><button class="variant-name-link" onclick="activateVariant(${nameArg})">${escapeHTML(row.name)}</button></td>` +
        `<td>${setting(questionsShuffledInVariant(row.name))}</td>` +
        `<td>${setting(answersShuffledInVariant(row.name))}</td>`,
      actions: reshuffle,
    };
  },
  rowClass: row => (activeVariant === row.name ? "variant-active" : ""),
  columnHeadings() {
    return {
      columns: [
        t("variants.col_variant"),
        t("variants.shuffle_questions"),
        t("variants.shuffle_answers"),
      ],
      actions: t("variants.col_actions"),
    };
  },
  renderHeadRow: logRowHTML,
  deleteGlyph: "\u274c",
  onDelete(name) {
    if (!hasVariant(name)) return false;
    dropVariant(name);
    if (activeVariant === name) activeVariant = null;
    // Deleting a form changes what is on screen, so redraw the cards too.
    renderQuestions();
    return true;
  },
  deleteTooltip: () => t("variants.delete_tooltip"),
  hideTable: () => questions.length === 0 && Object.keys(variants).length === 0,
});

/**
 * The Trash toggle's count. The button lives with the other log-level
 * buttons, not in the variants section: it reveals what the log has
 * deleted, which is a different idea from the printed forms, even though
 * both are readings of the same array. The un-interpolated key stays the
 * markup's static text; the count only ever decorates it at runtime.
 */
function renderTrashToggle() {
  const toggle = document.getElementById("trashToggleBtn");
  if (toggle === null) return;
  const dead = deadQuestions().length;
  toggle.textContent = dead > 0
    ? t("trash.toggle", { count: dead })
    : t("trash.label");
  // It opens a panel rather than doing something, so it is a toggle:
  // aria-pressed carries the open state for both the a11y tree and CSS.
  toggle.setAttribute("aria-pressed", trashOpen ? "true" : "false");
}

/**
 * The line under Add New Question, shown whenever at least one form
 * shuffles its questions — that is, whenever a new question will NOT
 * simply turn up at the end of what is on screen. It earns its place by
 * describing where the card the teacher just asked for went, which is
 * otherwise the first genuinely surprising thing the button does.
 */
function renderPropagateHint() {
  const hint = document.getElementById("propagateHint");
  if (hint === null) return;
  hint.hidden = !Object.keys(variants).some(name => questionsShuffledInVariant(name));
}

/**
 * The registry table: the log row plus one row per variant, each a
 * different printed form of the same questions. Hidden while the
 * document is empty (a table reading "Main 0" on a blank page is
 * noise); the create form stays available.
 */
function renderVariantsSection() {
  const elements = variantsElements();
  if (elements === null) return;
  // Offer the next free name in the create box (the table itself is drawn
  // from committed state by the widget). A value already in the box is
  // either a suggestion this renderer placed there or text the teacher is
  // typing; when it collides with a committed form we advance it, so an
  // import that brought in the offered letter never leaves the box sitting
  // open red. A genuine typing collision still flags: that goes through the
  // widget's live input guard, which this render pass does not run.
  const box = elements.variantName;
  if (box !== null) {
    const value = box.value.trim();
    if (value === "" || hasVariant(value)) {
      box.value = suggestVariantName();
    }
  }
  variantTable.render();
}

/* -------------------------------------------------------------------------
 * Tags section: the quiz-level Key/Value bag, rendered under the Date
 * field. It is the second instance of the shared keyedTable widget (the
 * variants registry is the first), so the two tables read as one design
 * language: a create row (Key + Value + Add Tag) above a read-only table
 * that borrows the registry table's chrome and delete glyph.
 *
 * The committed `tags` object is the ground truth that getQuizData() reads
 * — it changes only when the teacher commits a create or a delete, so the
 * uncommitted text in the create row never reaches a save or an export.
 * The widget turns a duplicated Key into a *prevention* rather than a
 * post-hoc flag: the moment the Key box holds a Key that already exists it
 * turns red, #tagsError names it, and Add Tag disables, so the bag can
 * never be handed a duplicate.
 *
 * Deliberately, the rendered row carries NO inline on* attribute: the
 * widget reaches every row through one delegated document listener, which
 * works for rows parsed at load time and rows inserted at runtime alike.
 * ------------------------------------------------------------------------- */

/** The committed bag, as rows for the read-only table. */
function tagRowsData() {
  return Object.keys(tags).map(key => ({ key, value: tags[key] }));
}

const tagsTable = createKeyedTable({
  keyInputId: "tagKey",
  createButtonId: "addTagBtn",
  tableId: "tagsTable",
  errorId: "tagsError",
  existingKeys: () => Object.keys(tags),
  // Shares the variants table's one parameterized duplicate string.
  duplicateMessage: key => t("keyed_table.duplicate", { kind: t("tags.kind"), name: key }),
  // A tag needs a Key; an empty Key box is not something you can add.
  isKeyUsable: key => key.trim() !== "",
  // Enter in either create-box adds the tag and returns the cursor to the
  // Key box, so a teacher can rattle off several tags from the keyboard.
  submitOnEnter: ["tagKey", "tagValue"],
  create: {
    readState() {
      const keyBox = document.getElementById("tagKey");
      const valueBox = document.getElementById("tagValue");
      const key = keyBox === null ? "" : keyBox.value.trim();
      if (key === "" || Object.prototype.hasOwnProperty.call(tags, key)) return null;
      return { key, value: valueBox === null ? "" : valueBox.value };
    },
    // Rebuild the bag with the newcomer appended. Object.fromEntries
    // defines own properties, so a "__proto__" Key stays ordinary data
    // rather than reaching the prototype setter.
    commit(state) {
      tags = Object.fromEntries([
        ...Object.keys(tags).map(key => [key, tags[key]]),
        [state.key, state.value],
      ]);
      // Clear the create row so the next tag starts blank, and so the
      // widget's guard re-disables Add Tag for the now-empty Key box.
      const keyBox = document.getElementById("tagKey");
      const valueBox = document.getElementById("tagValue");
      if (keyBox !== null) keyBox.value = "";
      if (valueBox !== null) valueBox.value = "";
    },
  },
  getRows: tagRowsData,
  renderRow(row) {
    // Read-only cells: what the teacher committed, as plain text.
    return {
      key: row.key,
      cells:
        `<td class="tag-key">${escapeHTML(row.key)}</td>` +
        `<td class="tag-value">${escapeHTML(row.value)}</td>`,
    };
  },
  columnHeadings() {
    return {
      columns: [t("tags.key"), t("tags.value")],
      actions: t("tags.actions"),
    };
  },
  onDelete(key) {
    if (!Object.prototype.hasOwnProperty.call(tags, key)) return false;
    tags = Object.fromEntries(
      Object.keys(tags)
        .filter(existing => existing !== key)
        .map(existing => [existing, tags[existing]])
    );
    return true;
  },
  deleteTooltip: () => t("tags.delete_tooltip"),
  deleteGlyph: "\u274c",
  hideTable: () => Object.keys(tags).length === 0,
});

/** Redraw the read-only tag table from the committed bag. */
function renderTagsSection() {
  tagsTable.render();
}

/** Add Tag: commit the create row's Key/Value as a new tag. */
export function addTag() {
  tagsTable.createItem();
}

/**
 * Delete Tag by Key. The table's Delete glyph reaches the widget's own
 * delegated listener; this exported form is the callable handle the
 * shipped page (and its tests) name directly.
 */
export function deleteTag(key) {
  tagsTable.removeItem(key);
}

export function renderQuestions() {
  const container = document.getElementById("questionsContainer");
  container.innerHTML = "";
  appendHTML(container, quizView().map((item, index) => questionCard(item, index + 1)).join(""));
  // Every card field is a grow-to-fit textarea: measure the freshly
  // rendered boxes once (a prefilled textarea does not size itself),
  // and keep each one in step while the teacher types. The re-render
  // above throws these nodes away, so the listeners leave with them.
  for (const box of container.querySelectorAll("textarea")) {
    autoGrow(box);
    box.addEventListener("input", () => autoGrow(box));
  }
  // The trash panel is a reading of the log, so it only belongs on the
  // log view; a variant view shows a printed form, where a deleted
  // question has simply already been skipped.
  if (activeVariant === null && trashOpen) {
    renderTrashSection(container);
  }
  renderTrashToggle();
  renderPropagateHint();
  renderVariantsSection();
  renderDocumentRow();
}

/**
 * Write one document-row button: the artifact's name, the tooltip that says
 * what shape the artifact has, and the qualifier naming the form it covers.
 *
 * Every label arrives already translated, because a key name carried in data
 * would never be rewritten to its index by the build (only literal t("key")
 * call sites are), and the artifact must contain no key-name string at all.
 */
function renderDocumentButton(id, name, tooltip, qualifier) {
  const element = document.getElementById(id);
  if (element === null) return;
  const label = element.querySelector(".doc-label");
  if (label !== null) label.textContent = name;
  const qualifierEl = element.querySelector(".doc-qualifier");
  if (qualifierEl !== null) {
    // The qualifier goes in as HTML because t() has already escaped the
    // variant name into it: the name is teacher data, not a translation.
    qualifierEl.innerHTML = qualifier;
    qualifierEl.hidden = qualifier === "";
  }
  element.setAttribute("title", tooltip);
}

/**
 * Label the document row for the view the teacher is looking at, so the
 * button that prints form B says so. The shared "Generate" verb and the
 * artifact names are static markup carrying data-i18n for applyLanguage();
 * only the qualifier after each name is written here.
 *
 * It is runtime text, so — like the question forms — this row re-renders
 * itself on a locale change instead of carrying a data-i18n attribute the
 * build could never have indexed. The qualifier is hidden when there is
 * nothing to say: the main view needs no "for Variant" clause, and a quiz
 * with no variants is not "for all" of them.
 */
function renderDocumentRow() {
  const perForm = activeVariant === null
    ? ""
    : t("actions.for_variant", { variant: String(activeVariant) });
  const allForms = Object.keys(variants).length > 0 ? t("actions.for_all_variants") : "";
  renderDocumentButton(
    "questionsDocBtn",
    t("actions.questions_doc"),
    t("actions.questions_doc_tooltip"),
    perForm
  );
  renderDocumentButton(
    "qaDocBtn",
    t("actions.qa_doc"),
    t("actions.qa_doc_tooltip"),
    perForm
  );
  renderDocumentButton(
    "answerGridBtn",
    t("actions.answer_grid"),
    t("actions.answer_grid_tooltip"),
    allForms
  );
}

/**
 * Create a variant from the create form (the Create Variant button).
 * Creation is guarded, not confirmed: a duplicate name disables the button
 * before the click (see the widget's live guard), and an empty name falls
 * back to the next free letter inside the widget's readState. A direct
 * call returns whether a form was actually created.
 */
export function createVariant() {
  if (!variantTable.createItem()) return false;
  renderQuestions();
  return true;
}

/** Show one variant's printed form in the editor and the generators. */
export function activateVariant(name) {
  if (!Array.isArray(variantRecords(name))) return;
  activeVariant = name;
  trashOpen = false;
  renderQuestions();
}

/** Back to the main (log) view: live questions, log order, canonical options. */
export function activateLog() {
  activeVariant = null;
  trashOpen = false;
  renderQuestions();
}

export function deleteVariant(name) {
  if (!hasVariant(name)) return;
  dropVariant(name);
  if (activeVariant === name) activeVariant = null;
  // Deletion is not confirmed and not announced: the row simply leaves
  // the read-only table, and the view falls back to the main log.
  renderQuestions();
}

/**
 * Roll a fresh order for an existing form: the same questions, a new
 * presentation. This is the only way a variant's shuffle can change
 * after it is created (the two order columns stay indicators, not
 * controls), and it is guarded by a confirm because it is the one action
 * in the app that silently invalidates work already done: any answer
 * sheet or grading document printed for this form is now wrong.
 * Re-rolling the whole form in one click is also strictly better than
 * the workaround it replaces (delete the variant and create it again),
 * which was unguarded, lost the name, and re-rolled option orders the
 * teacher may not have wanted touched.
 *
 * What gets re-rolled is what the variant's own data says it shuffles —
 * the same derivation the two columns display, so the disabled state can
 * never disagree with the row it sits in. A variant that reads as neither
 * is a copy of the main view, and its button is disabled rather than
 * silently permuting a form nobody asked to permute.
 */
export function reshuffleVariant(name) {
  const records = variantRecords(name);
  if (!Array.isArray(records)) return;
  const questionShuffled = !presentsInLogOrder(records);
  const answerShuffled = answersShuffledInVariant(name);
  if (!questionShuffled && !answerShuffled) return;
  if (!confirmDiscard(t("variants.reshuffle_confirm", { variant: name }))) return;

  let next = records;
  if (answerShuffled) {
    next = next.map(record => {
      const question = Number.isInteger(record.id) ? findQuestion(record.id) : undefined;
      if (question === undefined) return record;
      const fresh = { ...record, answerOrder: shuffledAnswerOrder(question) };
      // A roll that happens to land on the canonical order keeps the
      // field absent, which is the minimal form createVariant writes.
      if (isCanonicalOrder(question, fresh)) delete fresh.answerOrder;
      return fresh;
    });
  }
  // Copy first: fisherYates is in place, and `next` may still BE the
  // registry's own array when only the options were re-rolled.
  if (questionShuffled) next = fisherYates([...next]);
  replaceVariant(name, next);
  notify(t("variants.reshuffled", { variant: name }));
  renderQuestions();
}

export function updateQuestionText(id, value) {
  const question = findQuestion(id);
  if (question === undefined) return;
  question.text = value;
}

export function updateAnswer(id, aIndex, value) {
  const question = findQuestion(id);
  if (question === undefined || !Array.isArray(question.answers)) return;
  question.answers[aIndex] = value;
}

export function updateCorrectAnswer(id, aIndex, isChecked) {
  const question = findQuestion(id);
  if (question === undefined || !Array.isArray(question.correctAnswers)) return;
  question.correctAnswers[aIndex] = isChecked;
}

export function updateExplanation(id, value) {
  const question = findQuestion(id);
  if (question === undefined) return;
  question.explanation = value;
}

export function saveProgress() {
  const quizData = getQuizData();
  localStorage.setItem("quizData", serializeQuiz(quizData));
  notify(t("toast.saved"));
}

/**
 * Translate an import failure into a user-facing toast message.
 * Strict-import policy: the translated headline is followed by the
 * validator's technical issue list (English, for the console-savvy and
 * for bug reports); unknown errors are logged before the generic toast.
 */
function importErrorMessage(err) {
  if (err instanceof UnsupportedSchemaVersionError) {
    return t("toast.import_newer_version", { version: err.version });
  }
  if (err instanceof QuizImportError) {
    // Covers QuizDataError (validation issue list in .message) and the
    // parse/detect failures alike.
    return `${t("toast.import_failed")} ${err.message}`;
  }
  console.error(err);
  return t("toast.import_failed");
}

/**
 * Shared landing path for persisted data (localStorage entry). Parses,
 * version-detects, validates and migrates via the schema pipeline, then
 * populates the UI. Returns true on success.
 */
function applyImportedQuiz(text, successMsg) {
  try {
    const { data } = importQuiz(text);
    setQuizData(data);
    renderQuestions();
    notify(successMsg);
    return true;
  } catch (err) {
    notify(importErrorMessage(err));
    return false;
  }
}

export function loadProgress() {
  const saved = localStorage.getItem("quizData");
  if (saved) {
    applyImportedQuiz(saved, t("toast.loaded"));
  } else {
    notify(t("toast.no_saved"));
  }
}

export function previewQuiz() {
  const previewContent = document.getElementById("previewContent");
  previewContent.innerHTML = `
    <h3>${escapeHTML(document.getElementById("quizTitle").value)}</h3>
    <p><strong>${t("form.teacher_name")}:</strong> ${escapeHTML(document.getElementById("teacherName").value)}</p>
    <p><strong>${t("form.date")}:</strong> ${escapeHTML(document.getElementById("quizDate").value)}</p>
    ${activeVariant === null
      ? ""
      : `<p><strong>${t("variants.col_variant")}:</strong> ${escapeHTML(activeVariant)}</p>`}
    <p>${escapeHTML(document.getElementById("instructions").value)}</p>
    ${quizView()
      .map(
        (item, i) => `
      <div>
        <h4>${t("question.heading", { n: i + 1 })}</h4>
        <p>${escapeHTML(item.question.text)}</p>
        ${item.display
          .map(
            (canonical, j) =>
              `<p style='margin-left:20px;'>${String.fromCharCode(65 + j)}. ${escapeHTML(item.question.answers[canonical])}</p>`
          )
          .join("")}
      </div>`
      )
      .join("")}
  `;
  document.getElementById("previewModal").style.display = "block";
}

export function closePreview() {
  document.getElementById("previewModal").style.display = "none";
}

export function exportQuizData() {
  // Export the full quiz (log + registry) as a downloadable JSON file.
  // Use a Blob + object URL to ensure reliable download across browsers.
  const jsonStr = serializeQuiz(getQuizData());
  const blob = new Blob([jsonStr], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.setAttribute("href", url);
  a.setAttribute("download", "quiz_data.json");
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke the object URL to free memory.
  URL.revokeObjectURL(url);
}

export function importQuizData() {
  document.getElementById("importFileInput").click();
}

/**
 * Read a chosen File through the schema pipeline. Returns a promise that
 * settles once the file has been handled (the inline onchange attribute
 * ignores it; tests await it). Kept thin on purpose: all data judgement
 * lives in src/schema/index.js.
 */
export function handleFileImport(event) {
  const file = event.target.files[0];
  if (!file) {
    notify(t("toast.no_file_selected"));
    return Promise.resolve(false);
  }
  const reader = new FileReader();
  const settled = new Promise(resolve => {
    reader.onload = e => {
      resolve(applyImportedQuiz(e.target.result, t("toast.imported")));
      event.target.value = ""; // reset so re-choosing the same file re-fires change
    };
    reader.onerror = () => {
      notify(t("toast.import_failed"));
      event.target.value = "";
      resolve(false);
    };
  });
  reader.readAsText(file);
  return settled;
}

export function generateWordDocument() {
  let docContent = `
    <!DOCTYPE html>
    <html lang="${escapeHTML(getLocale())}">
    <head><meta charset="UTF-8"><title>${t("document.title")}</title></head><body>`;
  docContent += `
    <h2>${escapeHTML(document.getElementById("quizTitle").value)}</h2>
    <p><strong>${t("form.teacher_name")}:</strong> ${escapeHTML(document.getElementById("teacherName").value)}</p>
    <p><strong>${t("form.date")}:</strong> ${escapeHTML(document.getElementById("quizDate").value)}</p>
    <p>${escapeHTML(document.getElementById("instructions").value)}</p>`;
  quizView().forEach((item, i) => {
    docContent += `
      <div>
        <h4>${t("question.heading", { n: i + 1 })}</h4>
        <p>${escapeHTML(item.question.text)}</p>`;
    item.display.forEach((canonical, position) => {
      docContent += `<p style='margin-left:20px;'>${String.fromCharCode(65 + position)}. ${escapeHTML(item.question.answers[canonical])}</p>`;
    });
    docContent += `</div>`;
  });
  docContent += `</body></html>`;
  const blob = new Blob([docContent], { type: "application/msword" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "quiz_document" + variantFileSuffix() + ".doc";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function printAnswerSheet() {
  let content = `
    <!DOCTYPE html>
    <html lang="${escapeHTML(getLocale())}">
    <head><meta charset="UTF-8"><title>${t("answer_sheet.page_title")}</title></head><body>`;
  content += `
    <h2>${t("answer_sheet.heading", { title: document.getElementById("quizTitle").value })}</h2>`;
  quizView().forEach((item, i) => {
    const { question, display } = item;
    content += `
      <div>
        <h4>${t("question.heading", { n: i + 1 })}</h4>
        <p>${escapeHTML(question.text)}</p>`;
    display.forEach((canonical, position) => {
      // The key is read at the canonical index and printed at the
      // variant's letter, which is the whole point of the variant.
      const correct = Array.isArray(question.correctAnswers) &&
        question.correctAnswers[canonical] === true;
      content += `<p style='margin-left:20px;'>${String.fromCharCode(65 + position)}. ${escapeHTML(question.answers[canonical])} ${correct ? t("labels.correct") : ""}</p>`;
    });
    if (question.explanation) content += `<p><strong>${t("labels.explanation")}:</strong> ${escapeHTML(question.explanation)}</p>`;
    content += `</div>`;
  });
  content += `</body></html>`;
  const blob = new Blob([content], { type: "application/msword" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "answer_sheet" + variantFileSuffix() + ".doc";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/** Quote a CSV field when it holds a delimiter, a quote or a newline. */
function escapeCSV(value) {
  const str = String(value);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/**
 * The answer key of every printed form, as CSV text.
 *
 * Each option gets a column, so a question with four options spans four.
 * The first row carries the question's position in the form, the second
 * the presentation letter, and every later row is one form: 1 under the
 * letter that is correct there, 0 under every other one. The variant
 * names fill the first column.
 *
 * The forms can be compared column for column because the registry's
 * invariant puts every live question in every form. A form that still
 * comes out narrower (a hand-written record that dangles) is padded with
 * empty cells rather than shuffling the columns next to it.
 *
 * An empty `names` means the quiz has no forms yet; the grid then falls
 * back to the log view, so a quiz that never got a variant is still
 * gradeable from this file.
 */
export function buildAnswerGridCsv(names) {
  const forms = Array.isArray(names) && names.length > 0 ? names : [null];
  // Column c of the grid (0-based, after the name column) is owned by the
  // first form that reaches it; later forms line up beside it.
  const numbers = [];
  const letters = [];
  const rows = [];
  let width = 0;

  for (const name of forms) {
    let view;
    if (name === null) {
      view = logView();
    } else {
      const records = variantRecords(name);
      view = Array.isArray(records) ? viewFromRecords(records) : [];
    }
    const cells = [];
    view.forEach((item, position) => {
      const key = Array.isArray(item.question.correctAnswers)
        ? item.question.correctAnswers
        : [];
      item.display.forEach((canonical, letter) => {
        if (numbers[cells.length] === undefined) numbers[cells.length] = position + 1;
        if (letters[cells.length] === undefined) {
          letters[cells.length] = String.fromCharCode(65 + letter);
        }
        cells.push(key[canonical] === true ? "1" : "0");
      });
    });
    width = Math.max(width, cells.length);
    rows.push({ name: name === null ? t("variants.log_name") : name, cells });
  }

  const line = cells => cells.map(escapeCSV).join(",");
  const pad = cells => {
    const filled = cells.slice();
    while (filled.length < width) filled.push("");
    return filled;
  };
  const column = values => Array.from({ length: width }, (_, c) => (values[c] === undefined ? "" : values[c]));

  return [
    line([t("variants.col_variant"), ...column(numbers)]),
    line(["", ...column(letters)]),
    ...rows.map(row => line([row.name, ...pad(row.cells)])),
  ].join("\n");
}

/**
 * Download the whole quiz's answer key as `<quiz_name>_answers.csv`.
 * Like an export, and unlike the two printed documents, this is always
 * the whole document: every variant is in the file whatever form the
 * editor is showing, so the active view can never mislabel it.
 */
export function generateAnswerGrid() {
  const csv = buildAnswerGridCsv(Object.keys(variants));
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = (fileSlug(document.getElementById("quizTitle").value) || "quiz") + "_answers.csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke the object URL to free memory.
  URL.revokeObjectURL(url);
}

export function clearQuiz() {
  questions = [];
  tags = {};
  variants = {};
  activeVariant = null;
  trashOpen = false;
  document.getElementById("quizTitle").value = "";
  document.getElementById("teacherName").value = "";
  document.getElementById("instructions").value = "";
  document.getElementById("quizDate").value = "";
  // Clear any half-typed create rows too, so a pending Key/Value (or
  // variant name) does not survive a Clear into the next quiz.
  for (const id of ["tagKey", "tagValue", "variantName"]) {
    const box = document.getElementById(id);
    if (box) box.value = "";
  }
  renderTagsSection();
  renderQuestions();
  notify(t("toast.cleared"));
}

// Attach exported functions to the global window object so that inline onclick handlers can find them.
if (typeof window !== 'undefined') {
  Object.assign(window, {
    addQuestion,
    saveProgress,
    loadProgress,
    previewQuiz,
    exportQuizData,
    importQuizData,
    generateWordDocument,
    printAnswerSheet,
    generateAnswerGrid,
    clearQuiz,
    handleFileImport,
    closePreview,
    removeQuestion,
    restoreQuestion,
    updateQuestionText,
    updateAnswer,
    updateCorrectAnswer,
    updateExplanation,
    createVariant,
    activateVariant,
    activateLog,
    deleteVariant,
    reshuffleVariant,
    toggleTrash,
    addTag,
    deleteTag,
  });
}

// Tag- and variant-row wiring (the Key duplicate guard and the delegated
// delete glyph) now lives inside each keyedTable widget instance, which
// binds its own listeners on `document`. See src/keyedTable.js.

// Attach click listener for the Import button (no inline onclick needed)
if (typeof document !== 'undefined') {
  const importBtn = document.getElementById('importBtn');
  if (importBtn) {
    importBtn.addEventListener('click', importQuizData);
  }

  // Detect the active locale and translate all static markup.
  initI18n();

  // Language switcher (persists the user's choice for next load).
  mountLanguageSwitcher();

  // The document row's qualifiers depend on the registry and the view on
  // screen, so they are written at runtime even before there is anything
  // to print (the tooltips are runtime text too).
  renderDocumentRow();

  // Question forms and the registry table are rendered at runtime from
  // t() output, so they carry no data-i18n hooks for applyLanguage() to
  // update. Re-render them from the fresh locale when the user switches
  // languages. (Nothing to do while the document has neither questions
  // nor variants; this also keeps the hook safe to register before
  // #questionsContainer exists.)
  onLocaleChange(() => {
    if (questions.length > 0 || Object.keys(variants).length > 0) renderQuestions();
    // The tags table header and row chrome are runtime-rendered too, so
    // re-render them from the fresh locale. The table is read-only, so
    // there is nothing to sync back: the committed `tags` bag is already
    // the ground truth and a half-typed create row simply re-renders its
    // (untranslated) pending text, which the teacher can retype.
    renderTagsSection();
    // Same for the document row, which has runtime text whether or not the
    // quiz has any questions or forms yet.
    renderDocumentRow();
  });
}
