import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  activateLog,
  createVariant,
  getQuizData,
  renderQuestions,
  setQuizData,
  updateAnswer,
  updateCorrectAnswer,
} from '../../src/ui.js';

// The global "Shuffle Questions"/"Shuffle Answers" buttons used to
// permute the shared questions array in place. Shuffling is now a
// variant-only operation (the questions array is an append-only log), so
// these tests drive the create-variant form instead and pin the two
// properties the old buttons could not: the log is never reordered, and
// the answer key stays aligned with the option it belongs to.

function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle"><input id="teacherName"><textarea id="instructions"></textarea>
    <input id="quizDate"><div id="questionsContainer"></div>
    <div id="variantsSection">
      <input id="variantName" type="text">
      <input id="variantShuffleQuestions" type="checkbox" checked>
      <input id="variantShuffleAnswers" type="checkbox">
      <button id="createVariantBtn">Create Variant</button>
      <button id="trashToggleBtn">Trash</button>
      <table id="variantsTable"></table>
      <p id="variantError" hidden></p>
    </div>`;
}

function twoQuestions() {
  setQuizData({
    title: '', teacherName: '', instructions: '', date: '',
    questions: [
      { text: 'Q1', answers: ['A1', 'B1', 'C1', 'D1'], correctAnswers: [true, false, false, false], explanation: '', id: 0 },
      { text: 'Q2', answers: ['A2', 'B2', 'C2', 'D2'], correctAnswers: [false, true, false, false], explanation: '', id: 1 },
    ],
  });
  renderQuestions();
}

/** The option rows of one rendered card, as the teacher reads them. */
function optionRows(card: Element) {
  return Array.from(card.querySelectorAll('.answer-row')).map(row => {
    const box = row.querySelector('textarea') as HTMLTextAreaElement;
    return {
      text: box.value,
      checked: (row.querySelector('input[type="checkbox"]') as HTMLInputElement).checked,
      disabled: box.disabled,
    };
  });
}

/**
 * The second argument of every option row's handler, in presentation
 * order: the canonical option index the row hands its updater. jsdom only
 * compiles inline on* attributes for the document it parses first, so a
 * rendered row's handler cannot be fired here; reading the argument is
 * what pins the presentation-index-vs-canonical-index distinction the
 * variant view depends on (tests/artifact/shippedVariantWiring.test.ts
 * fires the real thing against the shipped bundle).
 */
function canonicalArgs(card: Element, attr: 'oninput' | 'onchange') {
  const selector = attr === 'oninput' ? 'textarea' : 'input[type="checkbox"]';
  return Array.from(card.querySelectorAll('.answer-row')).map(row => {
    const code = row.querySelector(selector)!.getAttribute(attr)!;
    const match = /^\s*update(?:Correct)?Answer\s*\(\s*\d+\s*,\s*(\d+)\s*,/.exec(code);
    expect(match, 'unexpected handler: ' + code).not.toBeNull();
    return Number(match![1]);
  });
}

/** Set the create form: name plus the two shuffle checkboxes. */
function fillCreateForm(name: string, shuffleQuestions: boolean, shuffleAnswers: boolean) {
  (document.getElementById('variantName') as HTMLInputElement).value = name;
  (document.getElementById('variantShuffleQuestions') as HTMLInputElement).checked = shuffleQuestions;
  (document.getElementById('variantShuffleAnswers') as HTMLInputElement).checked = shuffleAnswers;
}

// The fixtures keep the section's buttons so the DOM matches index.html,
// but a click cannot reach them here: jsdom compiles an inline onclick
// in a scope that does not see globals assigned to window from the test
// realm. So the tests call the handlers the attributes name, as
// tests/component/addQuestion.test.ts does.
const clickCreateVariant = () => createVariant();
const clickMain = () => activateLog();

describe('Shuffling through the variants section', () => {
  beforeEach(() => {
    setupDOM();
    twoQuestions();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a question-shuffled variant reorders the presentation but never the log', () => {
    // Deterministic random sequence (every draw is 0): Fisher-Yates
    // still produces a rotation, so the order must change.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    fillCreateForm('A', true, false);

    clickCreateVariant();

    expect(Object.keys(getQuizData().variants)).toEqual(['A']);
    // Presentation order: the first card is no longer Q1.
    const firstHeading = document.querySelector('.question .question-heading-text')!;
    expect(firstHeading.textContent).toContain('1');
    const firstTextInput = document.querySelector(
      '.question textarea'
    ) as HTMLTextAreaElement;
    expect(firstTextInput.value).toBe('Q2');
    // The log itself is untouched: same array, same ids, same order.
    expect(getQuizData().questions.map(q => q.id)).toEqual([0, 1]);
    expect(getQuizData().questions.map(q => q.text)).toEqual(['Q1', 'Q2']);
    // The variant is a projection: two records, one per live question.
    expect(getQuizData().variants.A.map(r => r.id)).toEqual([1, 0]);
    expect(getQuizData().variants.A.every(r => r.answerOrder === undefined)).toBe(true);
  });

  test('the option shuffle keeps every option next to its own key', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fillCreateForm('B', false, true);

    clickCreateVariant();

    const registry = getQuizData().variants.B;
    expect(registry.map(r => r.id)).toEqual([0, 1]); // no question reorder
    const rows = optionRows(document.querySelectorAll('.question')[0]);
    // The view is a permutation, not the canonical order.
    expect(rows.map(row => row.text)).not.toEqual(['A1', 'B1', 'C1', 'D1']);
    // Fairness: exactly one row is checked, and it is the row carrying
    // the option that is correct in the log.
    const checked = rows.filter(row => row.checked);
    expect(checked.length).toBe(1);
    expect(checked[0].text).toBe('A1');
    const second = optionRows(document.querySelectorAll('.question')[1]);
    expect(second.filter(row => row.checked).map(row => row.text)).toEqual(['B2']);
  });

  test('a variant created with neither shuffle reads exactly like the main view', () => {
    fillCreateForm('C', false, false);
    clickCreateVariant();

    // What the teacher reads: letters, option texts and key marks (the
    // read-only/disabled flag is a separate assertion below).
    const asRead = () =>
      Array.from(document.querySelectorAll('.question')).map(card =>
        optionRows(card).map(({ text, checked }) => ({ text, checked }))
      );
    const variantRows = asRead();
    clickMain();
    expect(variantRows).toEqual(asRead());
  });

  test('an option edit lands on the option you are looking at', () => {
    // Option rows are editable in every view, including a variant's. That
    // is safe because a row hands its handler the option's *canonical*
    // index rather than its presentation position, so editing the option
    // under presentation letter B edits that option in the log and
    // therefore in every other form too. (An earlier version of this test
    // asserted the variant view disabled them; that was both wrong about
    // the hazard and a worse editor.)
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fillCreateForm('D', false, true);

    clickCreateVariant();

    const card = () => document.querySelector('.question')!;
    const rows = () =>
      Array.from(card()!.querySelectorAll('.answer-row')).map(row =>
        (row.querySelector('textarea') as HTMLTextAreaElement).value
      );
    // With every random draw 0.5 the four options present as [0,3,1,2]:
    // presentation B is canonical 3, presentation C is canonical 1.
    expect(rows()).toEqual(['A1', 'D1', 'B1', 'C1']);
    expect(
      Array.from(card()!.querySelectorAll('.answer-row textarea, .answer-row input')).map(box => box.disabled)
    ).toEqual([false, false, false, false, false, false, false, false]);
    // The handoff itself. A row whose letter says B must call its handler
    // with 3, not with 1; a row that passed its own position would move
    // the wrong option, which is the bug that made these rows look
    // dangerous.
    expect(canonicalArgs(card()!, 'oninput')).toEqual([0, 3, 1, 2]);

    // What the teacher sees at presentation index 1 is canonical option 3,
    // so that is the slot the edit must land in.
    updateAnswer(0, 3, 'EDITED');
    renderQuestions();

    expect(getQuizData().questions[0].answers).toEqual(['A1', 'B1', 'C1', 'EDITED']);
    // And the row they were looking at is the one that changed, with
    // nothing else having moved out of its canonical slot.
    expect(rows()).toEqual(['A1', 'EDITED', 'B1', 'C1']);

    // The same text in the main view: there is only one copy of it.
    clickMain();
    expect(getQuizData().questions[0].answers).toEqual(['A1', 'B1', 'C1', 'EDITED']);
  });

  test('ticking a key in a variant marks the option it belongs to', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fillCreateForm('D', false, true);
    clickCreateVariant();

    const card = document.querySelector('.question')!;
    // Presentation C carries canonical option 1 ('B1'), and its checkbox
    // is wired to that index rather than to the letter beside it.
    expect(canonicalArgs(card, 'onchange')).toEqual([0, 3, 1, 2]);

    updateCorrectAnswer(0, 1, true);
    renderQuestions();

    const stored = getQuizData().questions[0];
    expect(stored.answers[1]).toBe('B1');
    expect(stored.correctAnswers[1]).toBe(true);
    // The key the view arrived with is untouched: ticking never moves the
    // answer key, it just sets another option's flag, exactly as in the
    // main view.
    expect(stored.correctAnswers[0]).toBe(true);
    // Two rows now read as keyed, and they are the two options the log
    // says are correct -- the letters are only where they are presented.
    expect(
      optionRows(document.querySelectorAll('.question')[0]).filter(row => row.checked).map(row => row.text)
    ).toEqual(['A1', 'B1']);
  });

  test('a duplicate name is refused without touching the registry', () => {
    fillCreateForm('E', false, false);
    clickCreateVariant();
    const before = JSON.stringify(getQuizData().variants);

    fillCreateForm('E', true, true);

    // A duplicated name is caught before it can be created: the Create
    // button disables and #variantError names it, so the teacher is never
    // interrupted with a popup the way the old flow did.
    const alertsBefore = (global as any).alert.mock.calls.length;
    (document.getElementById('variantName') as HTMLInputElement)
      .dispatchEvent(new Event('input', { bubbles: true }));
    expect((document.getElementById('createVariantBtn') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('variantError') as HTMLElement).hidden).toBe(false);

    clickCreateVariant();

    expect(JSON.stringify(getQuizData().variants)).toBe(before);
    expect((global as any).alert.mock.calls.length).toBe(alertsBefore);
  });

  test('an empty name field takes the next free letter', () => {
    fillCreateForm('A', false, false);
    clickCreateVariant();
    // The create form hands the teacher the next letter...
    expect((document.getElementById('variantName') as HTMLInputElement).value).toBe('B');
    (document.getElementById('variantName') as HTMLInputElement).value = '  ';
    (document.getElementById('variantShuffleQuestions') as HTMLInputElement).checked = false;

    clickCreateVariant();

    expect(Object.keys(getQuizData().variants)).toEqual(['A', 'B']);
  });
});
