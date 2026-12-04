import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { activateVariant, buildAnswerGridCsv, generateAnswerGrid, setQuizData } from '../../src/ui.js';

// The answer grid is the one artifact that covers *every* variant at once,
// so these tests pin the two things a grading script depends on: the shared
// header (row 1 = question position within the form, row 2 = presentation
// letter), and each variant row read in that variant's own order, with a 1
// only under the option the log says is correct.


function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle" value="My Quiz"><input id="teacherName"><input id="quizDate">
    <textarea id="instructions"></textarea>
    <div id="questionsContainer"></div>
    <div class="button-group">
      <button>Questions Doc</button>
      <button>Q&amp;A Doc</button>
      <button>Answer Grid</button>
    </div>`;
}

const QUESTION_LOG = [
  { text: 'Q1', answers: ['1a', '1b', '1c', '1d'], correctAnswers: [true, false, false, true], explanation: '', id: 0 },
  { text: 'Q2', answers: ['2a', '2b', '2c', '2d'], correctAnswers: [false, true, false, true], explanation: '', id: 1 },
  { text: 'Q3', answers: ['3a', '3b', '3c', '3d'], correctAnswers: [false, false, true, true], explanation: '', id: 2 },
];

/** Load the shared log plus the given registry. */
function loadQuiz(variants: Record<string, any[]>, questions = QUESTION_LOG) {
  setQuizData({
    title: 'My Quiz',
    teacherName: '',
    instructions: '',
    date: '',
    questions: questions.map(q => ({ ...q })),
    variants,
  });
}

/**
 * An option order that is neither canonical nor a reversal: presentation A
 * shows canonical option 1, B shows 0, C shows 3, D shows 2. A symmetric
 * permutation would let a position-vs-canonical mix-up pass.
 */
const SWAPPED = [1, 0, 3, 2];

/** Read a Blob's text the way the browser would download it. */
function blobText(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/**
 * Capture the download link the bundle builds: it removes the anchor as
 * soon as it has clicked it, so the only way to read its attributes is to
 * snapshot them from inside the click.
 */
function captureDownloads() {
  const captured: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    captured.push(this);
  });
  return captured;
}

describe('buildAnswerGridCsv', () => {
  beforeEach(() => {
    setupDOM();
  });

  test('the grid has the spec shape: shared header, one row per variant', () => {
    loadQuiz({
      A: [{ id: 0 }, { id: 1 }, { id: 2 }],
      B: [
        { id: 2, answerOrder: SWAPPED },
        { id: 1, answerOrder: SWAPPED },
        { id: 0, answerOrder: SWAPPED },
      ],
    });

    expect(buildAnswerGridCsv(['A', 'B']).split('\n')).toEqual([
      'Variant,1,1,1,1,2,2,2,2,3,3,3,3',
      ',A,B,C,D,A,B,C,D,A,B,C,D',
      // A: the log's order and the canonical letters, so each 1 sits where
      // the log put it.
      'A,1,0,0,1,0,1,0,1,0,0,1,1',
      // B: its own question order (Q3, Q2, Q1) and its own option order, so
      // every 1 sits under the letter that student sees it at.
      'B,0,0,1,1,1,0,1,0,0,1,1,0',
    ]);
  });

  test('a tombstoned question is in no row', () => {
    // The reference stays in the variant when a question is deleted (that is
    // what lets a restore put it back), so the grid skips it the way every
    // view does: 12 columns become 8, and the remaining keys keep their
    // letters.
    loadQuiz(
      { A: [{ id: 0 }, { id: 1 }, { id: 2 }] },
      QUESTION_LOG.map(q => (q.id === 2 ? { ...q, deleted: true } : q))
    );

    expect(buildAnswerGridCsv(['A']).split('\n')).toEqual([
      'Variant,1,1,1,1,2,2,2,2',
      ',A,B,C,D,A,B,C,D',
      'A,1,0,0,1,0,1,0,1',
    ]);
  });

  test('a form with a dangling reference is padded, not shifted', () => {
    loadQuiz({
      // B's hand-written entry points at an id the log does not have: the
      // schema allows it, and the columns beside it must not change meaning.
      A: [{ id: 0 }, { id: 1 }],
      B: [{ id: 0 }, { id: 99 }],
    });

    expect(buildAnswerGridCsv(['A', 'B']).split('\n')).toEqual([
      'Variant,1,1,1,1,2,2,2,2',
      ',A,B,C,D,A,B,C,D',
      'A,1,0,0,1,0,1,0,1',
      'B,1,0,0,1,,,,',
    ]);
  });

  test('a variant name that holds a comma is quoted', () => {
    loadQuiz({ 'A,B': [{ id: 0 }] });

    expect(buildAnswerGridCsv(['A,B']).split('\n')[2]).toBe('"A,B",1,0,0,1');
  });

  test('with no variants the grid falls back to the main view', () => {
    loadQuiz({});

    expect(buildAnswerGridCsv([]).split('\n')).toEqual([
      'Variant,1,1,1,1,2,2,2,2,3,3,3,3',
      ',A,B,C,D,A,B,C,D,A,B,C,D',
      'Main,1,0,0,1,0,1,0,1,0,0,1,1',
    ]);
  });
});

describe('generateAnswerGrid', () => {
  beforeEach(() => {
    setupDOM();
    loadQuiz({ A: [{ id: 0 }, { id: 1 }, { id: 2 }] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('downloads <quiz_name>_answers.csv holding the whole grid', async () => {
    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:test' as any);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const links = captureDownloads();

    generateAnswerGrid();

    expect(links.length).toBe(1);
    expect(links[0].getAttribute('download')).toBe('my_quiz_answers.csv');
    expect(revokeSpy).toHaveBeenCalledWith('blob:test');
    // The anchor is transient: it exists only to carry the click.
    expect(document.querySelector('a[download]')).toBeNull();

    const blob = createObjectURLSpy.mock.calls[0][0];
    expect(blob instanceof Blob).toBe(true);
    expect(blob.type).toBe('text/csv');
    expect(await blobText(blob)).toBe(buildAnswerGridCsv(['A']));
  });

  test('every variant is in the file whatever form is on screen', async () => {
    loadQuiz({ A: [{ id: 0 }], B: [{ id: 0, answerOrder: SWAPPED }] });
    // Reading variant B in the editor must not narrow the export to B: the
    // grid is the whole document, like an export rather than a print.
    activateVariant('B');
    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:test' as any);
    const links = captureDownloads();

    generateAnswerGrid();

    expect(links[0].getAttribute('download')).toBe('my_quiz_answers.csv');
    const csv = await blobText(createObjectURLSpy.mock.calls[0][0]);
    expect(csv.split('\n').map(line => line.split(',')[0])).toEqual([
      'Variant',
      '',
      'A',
      'B',
    ]);
  });

  test('a quiz with no title still gets a usable filename', () => {
    (document.getElementById('quizTitle') as HTMLInputElement).value = '   ';
    const links = captureDownloads();

    generateAnswerGrid();

    expect(links[0].getAttribute('download')).toBe('quiz_answers.csv');
  });
});
