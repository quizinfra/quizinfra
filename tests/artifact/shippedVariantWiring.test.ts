// End-to-end wiring test for the deployable artifact (docs/index.html).
//
// The component suite cannot cover any of this. It drives ui.js through
// jsdom's *test* realm, where an inline on* attribute is compiled
// against a scope that cannot see globals the test realm assigned to
// window, so clicking `onclick="createVariant()"` never reaches the
// handler (see tests/component/shuffle.test.ts). Here the page is a
// JSDOM instance of its own: the inlined bundle, the buttons in
// index.html and the handlers they name all live in one realm, so real
// clicks really fire.
//
// One jsdom limitation keeps the test honest about what it can prove:
// jsdom compiles on* content attributes only while parsing the original
// document. Anything the app renders later — question cards, the trash
// panel, the registry table — has inert handlers no click can reach. So
// this file drives the static buttons by clicking, and *audits* the
// rendered markup's handlers by name instead (test 3), which is the
// contract a real browser depends on.

import { describe, expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

import { CURRENT_VERSION, WRITTEN_VERSION } from '../../src/schema/index.js';

const ARTIFACT_PATH = join(process.cwd(), 'docs', 'index.html');
const html = existsSync(ARTIFACT_PATH) ? readFileSync(ARTIFACT_PATH, 'utf8') : null;

/** A v1 document, i.e. the oldest thing a real browser may hand us. */
function seedDocument() {
  return JSON.stringify({
    version: 1,
    title: 'Seed', teacherName: '', instructions: '', date: '',
    questions: [
      { text: 'Q1', answers: ['a1', 'b1'], correctAnswers: [true, false], explanation: '' },
      { text: 'Q2', answers: ['a2', 'b2'], correctAnswers: [false, true], explanation: '' },
      { text: 'Q3', answers: ['a3', 'b3'], correctAnswers: [true, false], explanation: '' },
    ],
  });
}

/** The shipped page, scripts executing in their own realm. */
function loadShippedApp(seed = true) {
  expect(html, 'docs/index.html is missing; run `npm run build`').not.toBeNull();
  const dom = new JSDOM(html as string, {
    runScripts: 'dangerously',
    url: 'http://localhost/',
  });
  const win = dom.window as any;
  // jsdom's window.alert is a not-implemented stub that logs a jsdomError;
  // collect the toasts instead so the test can assert on them.
  win.toasts = [];
  win.alert = (msg: string) => win.toasts.push(String(msg));
  if (seed) win.localStorage.setItem('quizData', seedDocument());
  return win;
}

/** The single button whose visible text is exactly `text`. */
function button(win: any, text: string): any {
  const matches = Array.from(win.document.querySelectorAll('button') as any[])
    .filter(el => (el.textContent ?? '').trim() === text);
  expect(matches.length, `expected exactly one "${text}" button, found ${matches.length}`).toBe(1);
  return matches[0];
}

function click(win: any, text: string) {
  button(win, text).click();
}

/** The document the page's own Save Progress button just wrote. */
function saved(win: any) {
  click(win, 'Save Progress');
  const raw = win.localStorage.getItem('quizData');
  expect(typeof raw, 'Save Progress wrote nothing').toBe('string');
  return JSON.parse(raw);
}

const cards = (win: any) => Array.from(win.document.querySelectorAll('#questionsContainer .question'));
const cardText = (card: any) => card.querySelector('input[type="text"]').value;
const optionInputs = (card: any) => Array.from(card.querySelectorAll('.answer-row input[type="text"]'));
const tableRows = (win: any) => Array.from(win.document.querySelectorAll('#variantsTable tbody tr'));
const rowName = (row: any) => row.querySelector('.variant-name-link')?.textContent;

describe('shipped artifact: the variant buttons are wired', () => {
  test('clicking Create Variant presents the form without touching the log', () => {
    const win = loadShippedApp();
    const doc = win.document;

    // A teacher's document arrives through the Load Progress button,
    // which is in the static markup and therefore really clickable.
    click(win, 'Load Progress');
    expect(cards(win).map(cardText)).toEqual(['Q1', 'Q2', 'Q3']);

    // The shuffle this button is about must be deterministic to assert.
    win.Math.random = () => 0;
    (doc.getElementById('variantName') as any).value = 'A';
    (doc.getElementById('variantShuffleQuestions') as any).checked = true;
    (doc.getElementById('variantShuffleAnswers') as any).checked = true;
    const toastsBeforeCreate = win.toasts.length;
    click(win, 'Create Variant');

    // Creating a form is not announced: no popup, the row simply appears.
    expect(win.toasts.length).toBe(toastsBeforeCreate);
    // The form is on screen: rotated order, and the shared option rows
    // stay editable (an edit is handed the option's canonical slot, so it
    // lands on the same option in every form; test 3 pins that).
    expect(cards(win).map(cardText)).toEqual(['Q2', 'Q3', 'Q1']);
    expect(optionInputs(cards(win)[0]).map(input => input.disabled)).toEqual([false, false]);

    // The registry table lists the log view and the new form, marks the
    // form active, and reports both settings from the data it holds.
    expect(tableRows(win).map(rowName)).toEqual(['Main', 'A']);
    expect(tableRows(win)[1].className).toContain('variant-active');
    expect(tableRows(win)[1].querySelector('td:nth-child(2) input').disabled).toBe(true);
    expect(
      Array.from(tableRows(win)[1].querySelectorAll('td:nth-child(2) input, td:nth-child(3) input'))
        .map(box => box.checked)
    ).toEqual([true, true]);
    // The create form is ready for the next printed form.
    expect((doc.getElementById('variantName') as any).value).toBe('B');

    // Back to the main view: the log is exactly what it always was.
    win.activateLog();
    expect(cards(win).map(cardText)).toEqual(['Q1', 'Q2', 'Q3']);
    expect(optionInputs(cards(win)[0]).map(input => input.disabled)).toEqual([false, false]);

    // And on the wire: the shuffle never permuted the log. The writer is
    // deliberately pinned behind the reader, so what a v1 browser saves
    // today is the v1 shape: stable ids and the registry stay in memory
    // until the pin moves (variantsCarryThrough.test.ts covers that
    // field, and the whole suite branches on the same pair of constants).
    const data = saved(win);
    expect(data.questions.map((q: any) => q.text)).toEqual(['Q1', 'Q2', 'Q3']);
    if (WRITTEN_VERSION === CURRENT_VERSION) {
      expect(data.questions.map((q: any) => q.id)).toEqual([0, 1, 2]);
      expect(Object.keys(data.variants)).toEqual(['A']);
      expect(data.variants.A.map((r: any) => r.id)).toEqual([1, 2, 0]);
    } else {
      expect(data.questions[0]).not.toHaveProperty('id');
      expect(data).not.toHaveProperty('variants');
    }
  });

  test('a tombstoned question leaves the quiz and comes back from the trash', () => {
    const win = loadShippedApp();
    const doc = win.document;
    click(win, 'Load Progress');

    // Removal is a flag, not a splice. (The card's Remove button is
    // rendered markup, so its handler is unreachable here; test 3 pins
    // that its onclick names a real function.)
    win.removeQuestion(0);
    expect(cards(win).map(cardText)).toEqual(['Q2', 'Q3']);
    const toggle = doc.getElementById('trashToggleBtn');
    expect(toggle.textContent).toBe('Trash (1)');

    // The toggle is static markup, so this click really fires: the trash
    // panel appears under the live cards, and it is the only place the
    // tombstone is visible.
    toggle.click();
    const trashed = Array.from(doc.querySelectorAll('.trash-card'));
    expect(trashed.length).toBe(1);
    expect(trashed[0].textContent).toContain('Q1');
    expect(trashed[0].querySelector('input')).toBeNull();

    win.restoreQuestion(0);
    expect(doc.querySelectorAll('.trash-card').length).toBe(0);
    expect(cards(win).map(cardText)).toEqual(['Q1', 'Q2', 'Q3']);
    expect(toggle.textContent).toBe('Trash');

    // Nothing was ever spliced out of the log, and the tombstone is gone.
    const data = saved(win);
    expect(data.questions.map((q: any) => q.text)).toEqual(['Q1', 'Q2', 'Q3']);
    expect(data.questions.some((q: any) => 'deleted' in q)).toBe(false);
    if (WRITTEN_VERSION === CURRENT_VERSION) {
      // The append-only log is what lands on disk: ids in append order.
      expect(data.questions.map((q: any) => q.id)).toEqual([0, 1, 2]);
    }
  });

  test('every rendered handler names a function the page exposes, and no shuffle button returns', () => {
    const win = loadShippedApp();
    click(win, 'Load Progress');
    (win.document.getElementById('variantName') as any).value = 'A';
    click(win, 'Create Variant');

    // Both halves of the markup: index.html's static buttons (whose
    // clicks test 1 and 2 exercised) and everything the bundle rendered
    // afterwards, which jsdom cannot click at all.
    const elements = Array.from(win.document.querySelectorAll('[onclick], [oninput], [onchange]') as any[]);
    expect(elements.length).toBeGreaterThan(10);
    for (const el of elements) {
      for (const attr of ['onclick', 'oninput', 'onchange']) {
        const code = el.getAttribute(attr);
        if (code === null) continue;
        const match = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(code);
        expect(match, `unparseable handler: ${code}`).not.toBeNull();
        expect(
          typeof win[match[1]],
          `${attr}="${code}" calls ${match[1]}(), which the bundle does not expose`
        ).toBe('function');
      }
    }

    // Shuffling is variant-only. A button that permutes the shared log
    // would leak one printed form's shuffle into every other form.
    const labels = Array.from(win.document.querySelectorAll('button') as any[])
      .map(el => (el.textContent ?? '').trim());
    for (const gone of ['Shuffle Questions', 'Shuffle Answers']) {
      expect(labels, `${gone} must stay removed`).not.toContain(gone);
    }
    for (const handler of ['shuffleQuestions', 'shuffleAnswers']) {
      expect(win[handler]).toBeUndefined();
    }
  });

  test('a card offers one removal, and a form row offers one re-shuffle', () => {
    const win = loadShippedApp();
    const doc = win.document;
    click(win, 'Load Progress');

    const labels = (card: any) => Array.from(card.querySelectorAll('button') as any[])
      .map(el => (el.textContent ?? '').trim());
    const firstButton = (card: any) => card.querySelector('button');

    // The log view has no form to take a question out of, so the only
    // removal it offers is the one that removes it from every form.
    for (const card of cards(win)) {
      expect(labels(card)).toEqual(['Remove Question']);
      // Each label must match the handler it calls: the one removal a card
      // offers tombstones the log, which is what every form reads from.
      expect(firstButton(card).getAttribute('onclick')).toMatch(/^removeQuestion\(\d+\)$/);
    }

    win.Math.random = () => 0;
    (doc.getElementById('variantName') as any).value = 'A';
    (doc.getElementById('variantShuffleQuestions') as any).checked = false;
    (doc.getElementById('variantShuffleAnswers') as any).checked = true;
    click(win, 'Create Variant');

    const variantCards = cards(win);
    expect(variantCards.length).toBe(3);
    for (const card of variantCards) {
      // The form view says the same thing in the same words. Removing a
      // question is an edit to the shared log, so there is only one
      // removal, it means the Trash, and the Trash means every form.
      // A second, quieter button beside it would invite a teacher to
      // hand a form a subset of the questions, and the two views would
      // disagree about what the quiz is.
      expect(labels(card)).toEqual(['Remove Question']);
      expect(firstButton(card).className).toContain('btn-danger');
    }

    // The row's own action, audited like every other handler jsdom
    // cannot click: it is the shared 🔀 emoji, so it says what it does
    // through its label as well as its glyph.
    const row = tableRows(win)[1];
    const reshuffle = row.querySelector('.variant-reshuffle-btn');
    expect(reshuffle.getAttribute('onclick')).toBe('reshuffleVariant("A")');
    expect((reshuffle.getAttribute('aria-label') ?? '').trim()).not.toBe('');
    expect(reshuffle.getAttribute('title')).toBe(reshuffle.getAttribute('aria-label'));
    expect(reshuffle.textContent.trim()).toBe('\u{1F500}');
    expect(reshuffle.disabled).toBe(false);
    // The delete glyph carries NO inline handler: unlike the reshuffle it
    // is not a confirm-gated action, so it reaches the app through the
    // shared widget's delegated document listener. Its data-key names the
    // form, and a real click on it removes the form.
    const del = row.querySelector('.variant-delete-btn');
    expect(del.getAttribute('onclick')).toBeNull();
    expect(del.getAttribute('data-key')).toBe('A');

    // A form that shuffles neither order is a copy of the main view, so
    // its button is disabled instead of silently permuting it.
    (doc.getElementById('variantName') as any).value = 'Copy';
    (doc.getElementById('variantShuffleAnswers') as any).checked = false;
    click(win, 'Create Variant');
    const copyRow = tableRows(win).find(each => rowName(each) === 'Copy');
    expect(copyRow.querySelector('.variant-reshuffle-btn').disabled).toBe(true);

    // And the one removal still means the log: the references stay, the
    // question stops rendering anywhere, and the Trash can hand it back.
    win.removeQuestion(0);
    expect(cards(win).map(cardText)).toEqual(['Q2', 'Q3']);
    win.activateLog();
    expect(cards(win).map(cardText)).toEqual(['Q2', 'Q3']);
    // On the wire (the writer is still pinned at v1, so the registry only
    // reaches disk once WRITTEN_VERSION catches up; variantsCarryThrough
    // covers the pin itself).
    const data = saved(win);
    expect(data.questions.map((question: any) => question.text)).toEqual(['Q1', 'Q2', 'Q3']);
    if (WRITTEN_VERSION === CURRENT_VERSION) {
      // The log keeps the question and only flags it, so the references in
      // every form survive intact and the Trash can hand it back.
      expect(data.questions[0].deleted).toBe(true);
      expect(data.variants.A.map((record: any) => record.id)).toEqual([0, 1, 2]);
    } else {
      // The writer is still pinned behind the reader, so a v1 browser
      // saves the v1 shape.
      expect(data.questions[0]).not.toHaveProperty('deleted');
      expect(data).not.toHaveProperty('variants');
    }
  });

  test('the trash toggle sits with the log, not with the variants', () => {
    // Purely static markup, so no Load Progress click is needed: this is
    // a claim about index.html as shipped. Deleting a question is a log
    // operation that affects every form, so its entry point belongs in
    // the log's own row of buttons; the variants table is a list of
    // projections and the trash is not one of the things a teacher
    // compares between them.
    const win = loadShippedApp(false);
    const toggle = win.document.getElementById('trashToggleBtn');

    expect(toggle).not.toBeNull();
    expect(win.document.getElementById('variantsSection').contains(toggle)).toBe(false);

    const group = toggle.closest('.button-group');
    const grouped = Array.from(group.querySelectorAll('button') as any[])
      .map(el => el.textContent.trim());
    expect(grouped).toEqual(['Add New Question', 'Trash', 'Preview Quiz', 'Clear Quiz']);
    // It is a button whose pressed state the bundle maintains.
    expect(toggle.getAttribute('onclick')).toBe('toggleTrash()');
  });

  test('an option row hands its handler the canonical option index', () => {
    const win = loadShippedApp();
    const doc = win.document;
    click(win, 'Load Progress');

    // Answer-order shuffle only, so card 1 is still Q1 and only its
    // options are permuted. Every draw 0.4 rotates two options.
    win.Math.random = () => 0.4;
    (doc.getElementById('variantName') as any).value = 'B';
    (doc.getElementById('variantShuffleQuestions') as any).checked = false;
    (doc.getElementById('variantShuffleAnswers') as any).checked = true;
    click(win, 'Create Variant');

    const card = cards(win)[0];
    expect(cardText(card)).toBe('Q1');
    const rows = Array.from(card.querySelectorAll('.answer-row') as any[]);
    expect(rows.map(row => row.querySelector('input[type="text"]').value)).toEqual(['b1', 'a1']);

    // The row the teacher reads as "A" is canonical option 1, and that is
    // the index its handlers carry -- not its presentation position, which
    // would send the edit to the wrong option and move the key.
    const argOf = (el: any, attr: string) => {
      const code = el.getAttribute(attr);
      const match = /^\s*update(?:Correct)?Answer\s*\(\s*\d+\s*,\s*(\d+)\s*,/.exec(code);
      expect(match, 'unexpected handler: ' + code).not.toBeNull();
      return Number(match[1]);
    };
    expect(rows.map(row => argOf(row.querySelector('input[type="text"]'), 'oninput'))).toEqual([1, 0]);
    expect(rows.map(row => argOf(row.querySelector('input[type="checkbox"]'), 'onchange'))).toEqual([1, 0]);

    // The two views agree about which row is keyed: the check sits on the
    // row presenting the option the log calls correct, wherever it moved.
    expect(rows.map(row => row.querySelector('input[type="checkbox"]').checked)).toEqual([false, true]);

    // Editing the row presented as "A" writes the option stored in slot 1.
    win.updateAnswer(0, 1, 'EDITED');
    expect(saved(win).questions[0].answers).toEqual(['a1', 'EDITED']);
  });
});
