// src/schema/engine.js
// The shape interpreter for the additive-only schema model. Each frozen
// version directory contributes ONE bundled module (vN/quiz.js) whose
// entire shipped declaration is a single SchemaVersion instance: a
// version number plus the data table mapping every field name to a
// field *kind*. This file owns the class and its private interpreter
// internals; the version directories own the data. The stages:
//
//   SchemaVersion#validate(raw)
//       type-check every PRESENT field against its kind (unknown
//       property names are ignored — see src/schema/README.md rule 3);
//   SchemaVersion#normalize(raw)
//       fill every ABSENT field with its kind's default — the blanket
//       type-based policy (any string → "", any array → [], any bag
//       → {}) — except for the "maybe" kinds, which leave an absent
//       field absent because absence is meaningful there;
//   SchemaVersion#blankQuestion()
//       a new empty question, filled from the same table.
//
// One table, one owner: validation, default-filling and blank questions
// are methods on the object that holds the table, so they can never
// disagree about which fields exist — each version declares its fields
// exactly once, at its construction site in vN/quiz.js. Later versions
// *extend* earlier tables (v2's quiz table spreads
// VERSION_1.shape.quiz and adds `tags` and `variants`, the variantBag
// kind, plus a third table, `variantQuestion`, declaring the fields of
// each variant record; v2's question table spreads
// VERSION_1.shape.question and adds the log fields `id` and `deleted`)
// — legal only because schema
// changes are additive-only and earlier versions are frozen; see
// src/schema/README.md. The dependency direction is strictly downward:
// vN may build on vN-1 and on this file, never upward.
//
// Fixed-cost like validate.js (src/schema/README.md rule 2): per-version
// policy lives in the shape tables, never in branches here. A new field
// *kind* (integerArray, maybeInteger, variantBag, …) is added to KINDS
// once, generic; a new *field* is only ever a new table entry in a new
// version directory.

import { Issues, hasOwn, isPlainObject } from "./validate.js";

/**
 * One frozen schema version: its number, its field tables, and the
 * pipeline stages the shared interpreter drives from them. Every
 * version behaves the same way, so declaring a version is purely data;
 * a version that ever genuinely needs different behavior subclasses
 * this and overrides the stage (index.js's getVersionOrThrow remains
 * the single place that decides what a version is and does).
 */
export class SchemaVersion {
  /**
   * @param {number} version the schemaVersion number this instance is
   * @param {{quiz: object, question: object, variantQuestion?: object}} shape
   *   the version's field tables (field name → field kind), declared
   *   exactly once in vN/quiz.js (src/schema/README.md rule 1). The
   *   optional `variantQuestion` table declares the fields of each item
   *   of a `variantBag` quiz-level field (the `variants` registry); record
   *   fields are table data like any other, so a future version can
   *   extend the record without touching this file.
   */
  constructor(version, shape) {
    this.version = version;
    this.shape = shape;
  }

  /**
   * Type-check `raw` as a document of this version. TYPE-STRICT,
   * PRESENCE-LENIENT: every field may be absent, anything present must
   * have the right type; unknown properties are ignored. Collects every
   * issue before throwing so a hand-edited file can be fixed in one
   * pass. Never mutates.
   * @returns {object} `raw` unchanged.
   * @throws {QuizDataError} listing every violation.
   */
  validate(raw) {
    const issues = new Issues();
    if (!isPlainObject(raw)) {
      issues.add(issues.root, "a quiz object", raw);
    } else {
      for (const [key, kind] of Object.entries(this.shape.quiz)) {
        // Kind checks receive the version's whole tables: the `questions`
        // and `variantBag` kinds interpret their nested items against the
        // `question` / `variantQuestion` tables; every other kind ignores them.
        kindOf(kind).check(issues, raw, key, `${issues.root}.${key}`, this.shape);
      }
      // The stamp is not a shape field: optional on disk (absent means
      // "legacy v1", decided by detectVersion), but when present it
      // must be honest about the version it claims.
      if (hasOwn(raw, "schemaVersion") && raw.schemaVersion !== this.version) {
        issues.add(`${issues.root}.schemaVersion`, String(this.version), raw.schemaVersion);
      }
    }
    issues.throwIfAny();
    return raw;
  }

  /**
   * Return a populated quiz copy of `raw`, filling only what is absent
   * with this version's kind defaults (a "maybe" field stays absent —
   * its absence is the data). Never mutates `raw`; the output is fully
   * independent of the input (all mutable containers are copied).
   * @param {object} raw a plain object (validated at this version upstream)
   */
  normalize(raw) {
    const filled = fillFields(raw, this.shape.quiz, {}, this.shape);
    // The stamp is only carried through if present — fabricating one
    // would forge a version claim, and detection happens before
    // normalization anyway.
    if (hasOwn(raw, "schemaVersion")) filled.schemaVersion = raw.schemaVersion;
    return filled;
  }

  /**
   * A blank question for the UI: the same kind defaults the normalizer
   * would fill, from the same table. Single source of truth for "what
   * does a new empty question contain" (the editor's four option rows
   * are a ui.js policy layered on top; the data model does not pin
   * option cardinality).
   */
  blankQuestion() {
    return fillFields({}, this.shape.question, {}, undefined);
  }
}

/**
 * The closed set of field kinds: how to check a present value and what
 * default an absent one gets. `check` gets the Issues collector (all
 * checks are presence-lenient — Issues.field handles the absent case);
 * `defaultValue` must return a fresh value per call (no shared `{}`/`[]`)
 * — except in the "maybe" kinds, which declare none and so leave an
 * absent field absent.
 * Arrays carry no cardinality constraint at the data-model level (the
 * four-option editor layout is a UI policy, not a schema one); item
 * types are still judged exactly. "questions" is quiz-level only: its
 * items are checked item-by-item against the version's question table.
 * "variantBag" is likewise interpreted against the version's
 * `variantQuestion` table: an item type (or record field) is table data,
 * never policy baked in here. The integer kinds check the JSON integer
 * *type* only — a record that references an id the question log does not
 * contain is deliberately the runtime's problem, not the data model's.
 */
const KINDS = {
  string: {
    check: (issues, object, key, path) =>
      issues.field(object, key, value => typeof value === "string", "a string", path),
    defaultValue: () => "",
  },
  stringArray: {
    check: (issues, object, key, path) => issues.arrayOf(object, key, "string", path),
    defaultValue: () => [],
  },
  booleanArray: {
    check: (issues, object, key, path) => issues.arrayOf(object, key, "boolean", path),
    defaultValue: () => [],
  },
  stringBag: {
    // Present bag must be a plain object of strings. JSON.parse
    // materialises a "__proto__" key as a plain own property, so a
    // "__proto__" entry is inert here — keys() iteration never touches
    // the prototype chain.
    check: (issues, object, key, path) => {
      if (!issues.field(object, key, isPlainObject, "an object (string -> string)", path)) {
        return;
      }
      const bag = object[key];
      Object.keys(bag).forEach(name => {
        if (typeof bag[name] !== "string") {
          issues.add(`${path}[${JSON.stringify(name)}]`, "a string", bag[name]);
        }
      });
    },
    defaultValue: () => ({}),
  },
  questions: {
    check: (issues, object, key, path, shape) =>
      collectQuestionsItems(issues, object, key, path, shape),
    defaultValue: () => [],
  },
  integerArray: {
    // Option positions (the answer order of one question) are JSON
    // integers.
    check: (issues, object, key, path) => issues.arrayOf(object, key, "integer", path),
    defaultValue: () => [],
  },
  // The "maybe" kinds: the same checks and the same copy-on-fill as
  // their plain twins, but NO defaultValue — normalize leaves the field
  // absent instead of fabricating one. They exist for fields where
  // absence is itself meaningful data and the blanket type-based default
  // would be a lie: filling `id: 0` for every un-minted question would
  // collide them all onto one identity (and every variant reference to 0
  // would then resolve to the wrong question, silently), and
  // `deleted: false` would turn "no opinion recorded" into "the teacher
  // says this one is live". Absence stays visible for the runtime to
  // interpret (id absent = never minted, deleted absent = live).
  maybeInteger: {
    check: (issues, object, key, path) =>
      issues.field(object, key, Number.isInteger, "an integer", path),
  },
  maybeBoolean: {
    check: (issues, object, key, path) =>
      issues.field(object, key, value => typeof value === "boolean", "a boolean", path),
  },
  variantBag: {
    // The `variants` registry: variant name -> array of variantQuestion
    // records, each item checked against the version's record table.
    check: (issues, object, key, path, shape) =>
      collectVariantBagItems(issues, object, key, path, shape),
    defaultValue: () => ({}),
    fill: (value, shape) => {
      if (!isPlainObject(value)) return copyValue(value); // wrong type: pass through
      // fromEntries (like the spread in copyValue, unlike `bag[name] = …`)
      // *defines* properties, so a JSON-parsed "__proto__" variant name
      // stays inert data — the same guarantee the stringBag comments pin.
      const recordShape = variantQuestionTable(shape);
      return Object.fromEntries(
        Object.keys(value).map(name => [
          name,
          Array.isArray(value[name])
            ? value[name].map(record =>
                isPlainObject(record)
                  ? fillFields(record, recordShape, {}, shape)
                  : copyValue(record)
              )
            : copyValue(value[name]), // wrong type: pass through for the validator
        ])
      );
    },
  },
};

/**
 * The record table a `variantBag` field interprets each variant's array
 * items against. A loud failure (test-time only) for a version that
 * declares a variantBag field without the accompanying variantQuestion
 * table.
 */
function variantQuestionTable(shape) {
  const table = shape === undefined ? undefined : shape.variantQuestion;
  if (table === undefined) {
    throw new Error(
      'a variantBag field requires a "variantQuestion" table in the version shape'
    );
  }
  return table;
}

/** Kind lookup with a loud failure for a table typo (test-time only). */
function kindOf(kind) {
  const definition = KINDS[kind];
  if (definition === undefined) {
    throw new Error(`unknown field kind "${kind}" in a shape table`);
  }
  return definition;
}

/** The `questions` field: an array of objects, each checked per the shape's question table. */
function collectQuestionsItems(issues, quiz, key, path, shape) {
  if (!issues.field(quiz, key, Array.isArray, "an array of questions", path)) {
    return;
  }
  quiz[key].forEach((question, index) => {
    const qPath = `${path}[${index}]`;
    if (!isPlainObject(question)) {
      issues.add(qPath, "a question object", question);
      return;
    }
    for (const [name, kind] of Object.entries(shape.question)) {
      kindOf(kind).check(issues, question, name, `${qPath}.${name}`, shape);
    }
  });
}

/**
 * The `variants` registry field: a plain object whose every entry is an
 * array of records, each record checked field-by-field against the
 * version's `variantQuestion` table — the same per-item interpretation
 * `questions` gets from the question table.
 *
 * Again no cardinality or referential constraint (src/schema/README.md
 * rule 5): a variant may reference an id the question log does not
 * contain, may reference one id twice, and may leave live questions out
 * entirely. Whether a reference resolves is a render-time decision (skip
 * it), never a schema one.
 */
function collectVariantBagItems(issues, object, key, path, shape) {
  if (
    !issues.field(
      object,
      key,
      isPlainObject,
      "an object (variant name -> array of variant question records)",
      path
    )
  ) {
    return;
  }
  const bag = object[key];
  const recordShape = variantQuestionTable(shape);
  Object.keys(bag).forEach(name => {
    const entryPath = `${path}[${JSON.stringify(name)}]`;
    const entry = bag[name];
    if (!Array.isArray(entry)) {
      issues.add(entryPath, "an array of variant question records", entry);
      return;
    }
    entry.forEach((record, index) => {
      const recordPath = `${entryPath}[${index}]`;
      if (!isPlainObject(record)) {
        issues.add(recordPath, "a variant question record", record);
        return;
      }
      for (const [field, kind] of Object.entries(recordShape)) {
        kindOf(kind).check(issues, record, field, `${recordPath}.${field}`, shape);
      }
    });
  });
}

/**
 * Shallow-copy present mutable containers (arrays, plain objects) so the
 * filled document never aliases the caller's; scalars pass through, and
 * so do wrong-typed values (normalization never repairs — those belong
 * to a file the validator already rejected on the pipeline path).
 */
function copyValue(value) {
  if (Array.isArray(value)) return [...value];
  if (isPlainObject(value)) return { ...value };
  return value;
}

/**
 * Fill every absent field of `source` per `shape` into `target`; never
 * mutates `source`. Fields absent from `shape` (unknown properties) are
 * dropped: the normalizer is whitelist-built, which is what "unknown
 * properties are ignored" means concretely.
 *
 * `tables` is the version's whole shape: nested-record kinds (`questions`
 * items, `variantBag` records) reach their item tables through it. A kind
 * may define its own `fill`; everything else is a shallow copy of what is
 * present.
 *
 * A kind with no `defaultValue` (a "maybe" kind) leaves its field absent:
 * for those fields absence is meaningful data, and inventing a
 * type-based default would be a lie the runtime could never recover from.
 */
function fillFields(source, shape, target, tables) {
  for (const [key, kind] of Object.entries(shape)) {
    const definition = kindOf(kind);
    if (!hasOwn(source, key)) {
      if (definition.defaultValue !== undefined) target[key] = definition.defaultValue();
      continue;
    }
    const value = source[key];
    if (kind === "questions") {
      target[key] = Array.isArray(value)
        ? value.map(item =>
            isPlainObject(item) ? fillFields(item, tables.question, {}, tables) : item
          )
        : copyValue(value); // wrong type: pass through for the validator
    } else if (definition.fill !== undefined) {
      target[key] = definition.fill(value, tables);
    } else {
      target[key] = copyValue(value);
    }
  }
  return target;
}
