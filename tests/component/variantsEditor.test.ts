import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  activateLog,
  activateVariant,
  addQuestion,
  clearQuiz,
  createVariant,
  deleteVariant,
  getQuizData,
  removeQuestion,
  renderQuestions,
  reshuffleVariant,
  restoreQuestion,
  setQuizData,
} from '../../src/ui.js';

// The variant registry's lifecycle, end to end: create a printed form,
// tombstone and resurrect a question, re-roll a form's order, and delete
// the form. The invariants these tests pin are the ones the design buys:
// one registry entry per write, the log never rewritten, the shuffle a
// form holds survives everything that happens to the questions it
// reorders, and every live question present in every form.

function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle" value="T"><input id="teacherName"><textarea id="instructions"></textarea>
    <input id="quizDate"><div id="questionsContainer"></div>
    <div id="previewModal" style="display:none;"><div id="previewContent"></div></div>
    <p id="propagateHint" hidden></p>
    <div id="variantsSection">
      <input id="variantName" type="text">
      <input id="variantShuffleQuestions" type="checkbox" checked>
      <input id="variantShuffleAnswers" type="checkbox" checked>
      <button>Create Variant</button>
      <button id="trashToggleBtn">Trash</button>
      <p id="variantError" hidden></p>
      <table id="variantsTable"></table>
    </div>`;
}

function quizWithThreeQuestions() {
  setQuizData({
    title: 'T', teacherName: '', instructions: '', date: '',
    questions: [
      { text: 'Q1', answers: ['a1', 'b1'], correctAnswers: [true, false], explanation: '', id: 0 },
      { text: 'Q2', answers: ['a2', 'b2'], correctAnswers: [false, true], explanation: '', id: 1 },
      { text: 'Q3', answers: ['a3', 'b3'], correctAnswers: [true, false], explanation: '', id: 2 },
    ],
  });
  renderQuestions();
}

/** Ask the create form for a variant; the form is the only writer. */
function create(name: string, shuffleQuestions = true, shuffleAnswers = true) {
  (document.getElementById('variantName') as HTMLInputElement).value = name;
  (document.getElementById('variantShuffleQuestions') as HTMLInputElement).checked = shuffleQuestions;
  (document.getElementById('variantShuffleAnswers') as HTMLInputElement).checked = shuffleAnswers;
  createVariant();
}

const registry = () => getQuizData().variants as Record<string, { id: number; answerOrder?: number[] }[]>;
const snapshot = () => JSON.parse(JSON.stringify(registry()));
const toast = () => String((global as any).alert.mock.calls.at(-1)?.[0] ?? '');

/** jsdom's own confirm answers "no", so every test that needs a handler
 * to get past its confirmation has to answer for itself. */
function answerConfirm(value: boolean) {
  (global as any).confirm = vi.fn(() => value);
}

/** The rendered registry table: the two order columns are indicators, and
 * the re-shuffle button's disabled state is derived from those same two. */
function tableRows() {
  return Array.from(document.querySelectorAll('#variantsTable tbody tr')).map(row => ({
    name: row.querySelector('.variant-name-link')!.textContent ?? '',
    settings: Array.from(row.querySelectorAll('td:nth-child(2) input, td:nth-child(3) input')).map(
      box => (box as HTMLInputElement).checked
    ),
    reshuffleDisabled: (row.querySelector('.variant-reshuffle-btn') as HTMLButtonElement | null)?.disabled,
    deleteDisabled: (row.querySelector('.variant-delete-btn') as HTMLButtonElement | null)?.disabled,
  }));
}

/** The option order the current view shows for its first card. */
function firstCardOptions() {
  const card = document.querySelector('.question')!;
  return Array.from(card.querySelectorAll('.answer-row')).map(row => ({
    text: (row.querySelector('textarea') as HTMLTextAreaElement).value,
    checked: (row.querySelector('input[type="checkbox"]') as HTMLInputElement).checked,
  }));
}

describe('Variant registry', () => {
  beforeEach(() => {
    localStorage.clear();
    setupDOM();
    clearQuiz();
    quizWithThreeQuestions();
    answerConfirm(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('creating a variant writes one registry entry and shows it', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(registry()).toEqual({});

    create('A');

    expect(Object.keys(registry())).toEqual(['A']);
    expect(registry().A.map(r => r.id)).toEqual([1, 2, 0]);
    // The new form becomes the one on screen, and the table lists both
    // it and the log view it came from.
    const rows = tableRows();
    expect(rows.map(row => row.name)).toEqual(['Main', 'A']);
    expect(rows[1].settings).toEqual([true, true]);
    expect(rows[1].reshuffleDisabled).toBe(false);
    // The log row is a view, not a form: it has no settings and no
    // buttons at all.
    expect(rows[0].settings).toEqual([]);
    expect(rows[0].reshuffleDisabled).toBeUndefined();
    expect(rows[0].deleteDisabled).toBeUndefined();
  });

  test('a new question joins every form, each in its own style', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    create('Shuffled');
    create('Ordered', false, false);
    const shuffledBefore = snapshot().Shuffled;
    const orderedBefore = snapshot().Ordered;
    expect(shuffledBefore.map(r => r.id)).toEqual([1, 2, 0]);
    expect(orderedBefore.map(r => r.id)).toEqual([0, 1, 2]);

    addQuestion(); // id 3, live, held by no form yet

    const shuffled = registry().Shuffled;
    const ordered = registry().Ordered;
    expect(shuffled.length).toBe(4);
    expect(ordered.length).toBe(4);
    // A form that re-orders anything gets the newcomer at a random slot
    // (random 0 puts it first) and, because it shuffles options, an
    // option order of its own. The blank question the editor appends has
    // four options.
    expect(shuffled[0]).toEqual({ id: 3, answerOrder: [1, 2, 3, 0] });
    // A form that presents the log's own order gets it at the end, with
    // no option order, because that is what its data says it is.
    expect(ordered).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }]);
    // Everything both forms already presented is byte-identical and in
    // the same relative order: a sheet printed before is still valid.
    expect(shuffled.filter(r => r.id !== 3)).toEqual(shuffledBefore);
    expect(ordered.filter(r => r.id !== 3)).toEqual(orderedBefore);
    // Adding a question is an edit to the log, so the editor goes back to
    // the log to show it, and says where the card went.
    expect(document.querySelectorAll('.question').length).toBe(4);
    expect((document.querySelector('.question .answer-row textarea') as HTMLTextAreaElement).disabled).toBe(false);
    expect(toast()).toContain('Question 4 added');
    expect(toast()).toContain('2 variant(s)');
  });

  test('no form is rewritten by a question it already holds', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    create('A');
    addQuestion();
    const before = JSON.stringify(registry());

    // Resurrecting a question that is already live, or re-running the
    // propagation over forms that already reference it, must be inert:
    // this is what lets a restore put a question back where it was.
    restoreQuestion(0);
    restoreQuestion(3);

    expect(JSON.stringify(registry())).toBe(before);
  });

  test('restoring brings a question back where it was, and into a form that never had it', () => {
    // "Short" is what an imported file with a subset looks like: the
    // schema allows the reference (rule 5), so the editor has to make the
    // best of it rather than error.
    setQuizData({
      title: 'T', teacherName: '', instructions: '', date: '',
      questions: [
        { text: 'Q1', answers: ['a1', 'b1'], correctAnswers: [true, false], explanation: '', id: 0 },
        { text: 'Q2', answers: ['a2', 'b2'], correctAnswers: [false, true], explanation: '', id: 1 },
        { text: 'Q3', answers: ['a3', 'b3'], correctAnswers: [true, false], explanation: '', id: 2 },
      ],
      variants: {
        Shuffled: [{ id: 1, answerOrder: [1, 0] }, { id: 2, answerOrder: [1, 0] }, { id: 0, answerOrder: [1, 0] }],
        Short: [{ id: 0 }, { id: 2 }],
      },
    });
    renderQuestions();
    const before = snapshot();

    removeQuestion(1);

    // Deleting is still one flag on one question: the registry does not
    // move at all, and both forms simply stop presenting it.
    expect(JSON.stringify(registry())).toBe(JSON.stringify(before));
    activateVariant('Shuffled');
    expect(document.querySelectorAll('.question').length).toBe(2);
    activateVariant('Short');
    expect(document.querySelectorAll('.question').length).toBe(2);

    restoreQuestion(1);

    // The form that held it is byte-identical, so the question reappears
    // in the same slot with the same swapped options...
    expect(registry().Shuffled).toEqual(before.Shuffled);
    // ...and the form that never received it gains it, at the end, with no
    // option order, because that form presents in log order.
    expect(registry().Short).toEqual([{ id: 0 }, { id: 2 }, { id: 1 }]);
    activateVariant('Shuffled');
    expect(document.querySelectorAll('.question').length).toBe(3);
    expect(firstCardOptions()).toEqual([
      { text: 'b2', checked: true },
      { text: 'a2', checked: false },
    ]);
  });

  test('the option order a form holds survives a question being deleted', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    create('A');
    const before = JSON.stringify(registry());
    activateVariant('A');
    // A is [Q2, Q3, Q1], each with its two options swapped.
    expect(registry().A.map(r => r.id)).toEqual([1, 2, 0]);
    expect(firstCardOptions()).toEqual([
      { text: 'b2', checked: true },
      { text: 'a2', checked: false },
    ]);

    removeQuestion(1); // the question the first card shows

    // One flag on one question: the registry is byte-identical.
    expect(JSON.stringify(registry())).toBe(before);
    // The variant skips it, and shows the next of its own order.
    expect(firstCardOptions()).toEqual([
      { text: 'b3', checked: false },
      { text: 'a3', checked: true },
    ]);

    restoreQuestion(1);
    // Resurrected with its shuffle intact: same card, same swapped row.
    expect(firstCardOptions()).toEqual([
      { text: 'b2', checked: true },
      { text: 'a2', checked: false },
    ]);
  });

  test('removing a question from a form view sends it to the Trash for everyone', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    create('A');
    create('B', false, false);
    const registryBefore = JSON.stringify(registry());
    activateVariant('A');
    const shown = registry().A[0].id;

    removeQuestion(shown);

    // One button, one meaning: the log holds the tombstone and the
    // registry never moves, so every form loses it at once.
    expect(getQuizData().questions.find(question => question.id === shown).deleted).toBe(true);
    expect(JSON.stringify(registry())).toBe(registryBefore);
    expect(document.querySelectorAll('.question').length).toBe(2);
    activateVariant('B');
    expect(document.querySelectorAll('.question').length).toBe(2);
    // Still in the log, which is where the Trash reads from.
    activateLog();
    expect(document.querySelectorAll('.trash-card').length).toBe(0);
  });

  test('deleting a variant drops its entry and returns to the main view', () => {
    create('A');
    create('B');
    activateVariant('B');

    deleteVariant('B');

    expect(Object.keys(registry())).toEqual(['A']);
    // Deleting a form is not announced: the row simply leaves the table and
    // the view falls back to the log, so the cards are editable again.
    expect((document.querySelector('.question .answer-row textarea') as HTMLTextAreaElement).disabled).toBe(false);
  });

  test('re-shuffling rolls a new presentation for everything the form shuffles', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    create('A');
    const before = snapshot().A;
    expect(before.map(r => r.id)).toEqual([1, 2, 0]);
    expect(before.map(r => r.answerOrder)).toEqual([[1, 0], [1, 0], [1, 0]]);
    answerConfirm(true);
    // 0.5 rolls a two-option order back onto the canonical order.
    random.mockReturnValue(0.5);

    reshuffleVariant('A');

    expect((global as any).confirm).toHaveBeenCalledTimes(1);
    expect(String((global as any).confirm.mock.calls[0][0])).toContain('A');
    const after = registry().A;
    // Same questions, and the question order really did move...
    expect(after.map(r => r.id).slice().sort()).toEqual([0, 1, 2]);
    expect(after.map(r => r.id)).toEqual([1, 0, 2]);
    // ...while each option order, having landed on the canonical order,
    // is written as an absent field rather than a redundant [0, 1].
    expect(after.every(r => r.answerOrder === undefined)).toBe(true);
    expect(toast()).toContain('re-shuffled');
  });

  test('re-shuffling a form that only swaps options leaves its question order alone', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    create('A', false, true);
    activateVariant('A');
    expect(tableRows()[1].settings).toEqual([false, true]);
    expect(tableRows()[1].reshuffleDisabled).toBe(false);
    const before = snapshot().A;
    random.mockReturnValue(0.5);

    reshuffleVariant('A');

    const after = registry().A;
    expect(after.map(r => r.id)).toEqual(before.map(r => r.id));
    expect(after.every(r => r.answerOrder === undefined)).toBe(true);
    // Now the form reads as a copy of the main view, so its own row says
    // so, and the button disables itself instead of silently permuting a
    // form nobody asked to permute.
    expect(tableRows()[1].settings).toEqual([false, false]);
    expect(tableRows()[1].reshuffleDisabled).toBe(true);
  });

  test('declining the confirm keeps the form exactly as it was', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    create('A');
    const before = JSON.stringify(registry());
    const toasts = (global as any).alert.mock.calls.length;
    answerConfirm(false);

    reshuffleVariant('A');

    expect((global as any).confirm).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(registry())).toBe(before);
    expect((global as any).alert.mock.calls.length).toBe(toasts);
  });

  test('a form that shuffles neither order has nothing to re-roll', () => {
    create('Copy', false, false);
    const before = JSON.stringify(registry());
    const toasts = (global as any).alert.mock.calls.length;
    answerConfirm(true);

    expect(tableRows()[1].settings).toEqual([false, false]);
    expect(tableRows()[1].reshuffleDisabled).toBe(true);
    reshuffleVariant('Copy');

    expect((global as any).confirm).not.toHaveBeenCalled();
    expect(JSON.stringify(registry())).toBe(before);
    expect((global as any).alert.mock.calls.length).toBe(toasts);
  });

  test('the hint under Add New Question appears only when a form re-orders questions', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const hidden = () => (document.getElementById('propagateHint') as HTMLElement).hidden;
    expect(hidden()).toBe(true);

    create('Options only', false, true);
    // Options swap, questions stay in log order, so a new question really
    // does turn up at the end of what is on screen.
    expect(hidden()).toBe(true);

    create('Reordered', true, false);
    expect(hidden()).toBe(false);

    deleteVariant('Reordered');
    expect(hidden()).toBe(true);
  });

  test('a dangling reference renders nothing and is left alone', () => {
    // Hand-written registry entry, as an imported file could carry: the
    // schema allows the reference (rule 5: no referential constraint),
    // so the render must tolerate it rather than error.
    setQuizData({
      title: 'T', teacherName: '', instructions: '', date: '',
      questions: [
        { text: 'Q1', answers: ['a1', 'b1'], correctAnswers: [true, false], explanation: '', id: 0 },
      ],
      variants: { ghost: [{ id: 99 }, { id: 0 }] },
    });
    renderQuestions();

    activateVariant('ghost');
    // The unresolvable record is skipped; the live one still renders.
    expect(document.querySelectorAll('.question').length).toBe(1);
    // Nothing about the form reads as shuffled, so there is nothing for
    // the re-shuffle button to do.
    expect(tableRows()[1].settings).toEqual([false, false]);
    expect(tableRows()[1].reshuffleDisabled).toBe(true);
    const before = JSON.stringify(registry());

    renderQuestions();
    reshuffleVariant('ghost');

    expect(JSON.stringify(registry())).toBe(before);
  });

  test('an imported "__proto__" variant name stays inert data', () => {
    setQuizData({
      title: 'T', teacherName: '', instructions: '', date: '',
      questions: [{ text: 'Q1', answers: ['a1'], correctAnswers: [true], explanation: '', id: 0 }],
      variants: JSON.parse('{"__proto__": [{"id": 0}]}'),
    });
    renderQuestions();
    activateVariant('__proto__');

    expect(Object.getPrototypeOf(registry())).toBe(Object.prototype);
    expect(tableRows().map(row => row.name)).toEqual(['Main', '__proto__']);
    deleteVariant('__proto__');
    expect(Object.keys(registry())).toEqual([]);
  });

  test('a fresh document drops the ephemeral view', () => {
    create('A');
    activateVariant('A');
    removeQuestion(0);
    expect(document.querySelector('.trash-card')).toBeNull();

    quizWithThreeQuestions(); // landing a different document

    expect(document.querySelectorAll('.question').length).toBe(3);
    expect((document.querySelector('.question .answer-row textarea') as HTMLTextAreaElement).disabled).toBe(false);
  });

  test('importing a form that holds the offered letter advances the create box', () => {
    // Importing a quiz that already has a form named "A" must not leave the
    // create box sitting open red on a name the teacher never typed. The
    // renderer, which owns that suggestion, rolls forward to a free letter.
    setQuizData({
      title: 'T', teacherName: '', instructions: '', date: '',
      questions: [{ text: 'Q1', answers: ['a1', 'b1'], correctAnswers: [true, false], explanation: '', id: 0 }],
      variants: { A: [{ id: 0 }] },
    });
    renderQuestions();

    const box = document.getElementById('variantName') as HTMLInputElement;
    expect(box.value).not.toBe('A');
    expect(box.value).toBe('B');
    expect((document.getElementById('variantError') as HTMLElement).hidden).toBe(true);
  });

  test('typing a name a form already holds is still refused, in the shared wording', () => {
    // The import bump above must not weaken the real guard: a name the
    // teacher actually types that a form already holds turns the box red and
    // names the offender, using the same "a <kind> named <name> already
    // exists." sentence the tags table shares.
    create('A');
    const box = document.getElementById('variantName') as HTMLInputElement;
    box.value = 'A';
    box.dispatchEvent(new Event('input', { bubbles: true }));

    expect((document.getElementById('variantError') as HTMLElement).hidden).toBe(false);
    expect((document.getElementById('variantError') as HTMLElement).textContent)
      .toContain('A variant named A already exists.');
  });
});
