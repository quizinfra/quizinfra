import { describe, expect, test } from 'vitest';
import {
  getQuizData,
  removeQuestion,
  renderQuestions,
  restoreQuestion,
  setQuizData,
  toggleTrash,
} from '../../src/ui.js';

// Deleting a question is a tombstone, not a splice: the log is
// append-only, so the question keeps its slot and its stable id and
// every variant's reference (and option order) survives. These tests
// pin both halves of that — the question disappears from the quiz and
// comes back from the trash, and the log itself never shrinks.

function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle"><input id="teacherName"><textarea id="instructions"></textarea>
    <input id="quizDate"><div id="questionsContainer"></div>
    <div id="variantsSection">
      <input id="variantName" type="text">
      <input id="variantShuffleQuestions" type="checkbox" checked>
      <input id="variantShuffleAnswers" type="checkbox">
      <button>Create Variant</button>
      <button id="trashToggleBtn">Trash</button>
      <table id="variantsTable"></table>
    </div>`;

  setQuizData({
    title: '', teacherName: '', instructions: '', date: '',
    questions: [
      { text: 'Q?', answers: ['A', 'B', 'C', 'D'], correctAnswers: [false, true, false, false], explanation: '' },
      { text: 'Q2?', answers: ['A', 'B', 'C', 'D'], correctAnswers: [true, false, false, false], explanation: '' },
    ],
  });
  renderQuestions();
}

describe('Remove Question button', () => {
  test('hides the question without splicing the log', () => {
    setupDOM();
    // Direct call, by stable id (never by array position).
    removeQuestion(0);

    expect(document.querySelectorAll('.question').length).toBe(1);
    const remaining = document.querySelector('.question input[type="text"]') as HTMLInputElement;
    expect(remaining.value).toBe('Q2?');
    // The data is still there, tombstoned: same slot, same id.
    const log = getQuizData().questions;
    expect(log.length).toBe(2);
    expect(log[0].id).toBe(0);
    expect(log[0].deleted).toBe(true);
    expect('deleted' in log[1]).toBe(false);
  });

  test('the trash panel shows it and restore brings it back', () => {
    setupDOM();
    removeQuestion(0);
    toggleTrash();

    const trashed = document.querySelector('.trash-card');
    expect(trashed).not.toBeNull();
    expect(trashed!.textContent).toContain('Q?');
    // A tombstone is read-only: only the Restore button is offered.
    expect(trashed!.querySelector('input')).toBeNull();
    expect((trashed!.querySelector('button') as HTMLButtonElement).textContent).toBe('Restore');

    restoreQuestion(0);

    expect(document.querySelector('.trash-card')).toBeNull();
    expect(document.querySelectorAll('.question').length).toBe(2);
    expect('deleted' in getQuizData().questions[0]).toBe(false);
  });

  test('the trash toggle carries the live tombstone count', () => {
    setupDOM();
    const toggle = document.getElementById('trashToggleBtn')!;
    expect(toggle.textContent).toBe('Trash');

    removeQuestion(0);
    expect(toggle.textContent).toBe('Trash (1)');

    // Opening the panel is a log-level view: it drops out of any
    // variant, and the count survives while it is open. (The button's
    // label now carries the count, so the test drives the handler the
    // way the inline onclick would.)
    toggleTrash();
    expect(document.querySelector('.trash-card')).not.toBeNull();
    expect(toggle.textContent).toBe('Trash (1)');

    restoreQuestion(0);
    expect(toggle.textContent).toBe('Trash');
  });

  test('the toggle reports whether the panel is open', () => {
    setupDOM();
    const toggle = document.getElementById('trashToggleBtn')!;
    // It opens a panel rather than doing something, so it is a toggle:
    // aria-pressed is both the a11y state and the CSS hook that makes the
    // button look pressed, so a regression here quietly breaks both.
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggleTrash();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    toggleTrash();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  test('closing the trash returns to the main view', () => {
    setupDOM();
    removeQuestion(0);
    toggleTrash();
    expect(document.querySelectorAll('.question').length).toBe(1);
    expect(document.querySelectorAll('.trash-card').length).toBe(1);

    toggleTrash();
    expect(document.querySelectorAll('.trash-card').length).toBe(0);
    expect(document.querySelectorAll('.question').length).toBe(1);
  });
});
