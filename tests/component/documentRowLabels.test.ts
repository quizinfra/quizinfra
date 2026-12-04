import { beforeEach, describe, expect, test } from 'vitest';
import { getLocale, initI18n, mountLanguageSwitcher, setLocale, t } from '../../src/i18n/index.js';
import {
  activateLog,
  activateVariant,
  clearQuiz,
  createVariant,
  deleteVariant,
  setQuizData,
} from '../../src/ui.js';

// The document row now says "Generate" once and lets each button name the
// artifact it makes, qualified by the form that artifact covers. These tests
// pin the qualification rules (the main view carries no "for Variant"
// clause, a quiz without forms is not "for all" of them) and the fact that
// the qualifier is runtime text, so it follows both the view and the locale.

function setupDOM() {
  document.body.innerHTML = `
    <div id="langSwitcher"></div>
    <input id="quizTitle"><input id="teacherName"><input id="quizDate">
    <textarea id="instructions"></textarea>
    <div id="questionsContainer"></div>
    <div id="variantsSection">
      <input id="variantName" type="text">
      <input id="variantShuffleQuestions" type="checkbox" checked>
      <input id="variantShuffleAnswers" type="checkbox">
      <button id="createVariantBtn">Create Variant</button>
      <table id="variantsTable"></table>
      <p id="variantError" hidden></p>
    </div>
    <div class="button-group document-group">
      <span class="group-label" data-i18n="actions.generate">Generate</span>
      <button id="questionsDocBtn"><span class="doc-label">Questions Doc</span> <span class="doc-qualifier" hidden></span></button>
      <button id="qaDocBtn"><span class="doc-label">Q&amp;A Doc</span> <span class="doc-qualifier" hidden></span></button>
      <button id="answerGridBtn"><span class="doc-label">Answer Grid</span> <span class="doc-qualifier" hidden></span></button>
    </div>`;
}

const button = (id: string) => document.getElementById(id) as HTMLButtonElement;

/** The name of the artifact the button makes, without its qualifier. */
const artifactName = (id: string) => button(id).querySelector('.doc-label')!.textContent;

/** The qualifier as the teacher reads it; '' when there is nothing to say. */
function qualifier(id: string) {
  const el = button(id).querySelector('.doc-qualifier')!;
  return el.hidden ? '' : el.textContent;
}

/** The whole button label, which is what its accessible name is built from. */
const label = (id: string) => button(id).textContent!.trim();

/** Read the row's strings from the locale files under `locale`. */
function rowStrings(locale: string, variant?: string) {
  const previous = getLocale();
  setLocale(locale);
  const strings = {
    generate: t('actions.generate'),
    questionsDoc: t('actions.questions_doc'),
    qaDoc: t('actions.qa_doc'),
    answerGrid: t('actions.answer_grid'),
    questionsDocTooltip: t('actions.questions_doc_tooltip'),
    forVariant: variant === undefined ? '' : t('actions.for_variant', { variant }),
    forAllVariants: t('actions.for_all_variants'),
  };
  setLocale(previous);
  return strings;
}

function switchTo(lang: string) {
  const select = document.getElementById('langSwitcherSelect') as HTMLSelectElement;
  expect(select, 'switcher <select> was not mounted').not.toBeNull();
  select.value = lang;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Load a log with `count` questions, one correct option each. */
function loadQuiz(count: number, variants: Record<string, any[]> = {}) {
  setQuizData({
    title: 'Labels',
    teacherName: '',
    instructions: '',
    date: '',
    questions: Array.from({ length: count }, (_, i) => ({
      text: `Q${i + 1}`,
      answers: ['a', 'b', 'c', 'd'],
      correctAnswers: [i % 4 === 0, i % 4 === 1, i % 4 === 2, i % 4 === 3],
      explanation: '',
      id: i,
    })),
    variants,
  });
}

const DOCUMENT_BUTTON_IDS = ['questionsDocBtn', 'qaDocBtn', 'answerGridBtn'];

describe('The document row names each artifact once', () => {
  beforeEach(() => {
    localStorage.clear();
    setLocale('en');
    setupDOM();
    initI18n();
    mountLanguageSwitcher();
    // ui.js keeps the log and the registry at module scope across tests.
    clearQuiz();
  });

  test('the verb sits outside the buttons, so no button repeats it', () => {
    loadQuiz(1);
    const en = rowStrings('en');

    expect(document.querySelector('.document-group .group-label')!.textContent).toBe(en.generate);
    for (const id of DOCUMENT_BUTTON_IDS) {
      expect(artifactName(id)).not.toMatch(/\bgenerate\b/i);
    }
    expect(artifactName('questionsDocBtn')).toBe(en.questionsDoc);
    expect(artifactName('qaDocBtn')).toBe(en.qaDoc);
    expect(artifactName('answerGridBtn')).toBe(en.answerGrid);
  });

  test('each button says what it makes through its tooltip', () => {
    loadQuiz(1);

    // The names got short, so the artifact's shape (a Word document, a CSV)
    // lives in the tooltip rather than in the label.
    expect(button('questionsDocBtn').getAttribute('title')).toBe(
      rowStrings('en').questionsDocTooltip
    );
    expect(button('qaDocBtn').getAttribute('title')).toContain('Word');
    expect(button('answerGridBtn').getAttribute('title')).toContain('CSV');
  });

  test('a quiz with no variants qualifies nothing', () => {
    loadQuiz(1);
    activateLog();

    for (const id of DOCUMENT_BUTTON_IDS) {
      expect(qualifier(id), id).toBe('');
      expect(button(id).querySelector('.doc-qualifier')!.hidden, id).toBe(true);
    }
    expect(label('answerGridBtn')).toBe('Answer Grid');
  });

  test('the main view carries no variant, so it is not qualified', () => {
    loadQuiz(2, { A: [{ id: 0 }, { id: 1 }], B: [{ id: 1 }, { id: 0 }] });
    activateLog();

    expect(qualifier('questionsDocBtn')).toBe('');
    expect(qualifier('qaDocBtn')).toBe('');
    // The grid always covers every form, so once there is more than one
    // view to choose from it has to say which one it is not.
    expect(qualifier('answerGridBtn')).toBe('for all Variants');
    expect(label('answerGridBtn')).toBe('Answer Grid for all Variants');
  });

  test('a variant view names the variant on the two per-form documents', () => {
    loadQuiz(2, { A: [{ id: 0 }, { id: 1 }], B: [{ id: 1 }, { id: 0 }] });
    activateVariant('B');

    const en = rowStrings('en', 'B');
    expect(qualifier('questionsDocBtn')).toBe(en.forVariant);
    expect(qualifier('qaDocBtn')).toBe(en.forVariant);
    expect(label('questionsDocBtn')).toBe('Questions Doc for Variant B');
    expect(label('qaDocBtn')).toBe('Q&A Doc for Variant B');
    expect(qualifier('answerGridBtn')).toBe('for all Variants');
  });

  test('the qualifier follows the form on screen, button for button', () => {
    loadQuiz(2, { A: [{ id: 0 }, { id: 1 }], B: [{ id: 1 }, { id: 0 }] });

    activateVariant('A');
    expect(label('qaDocBtn')).toBe('Q&A Doc for Variant A');
    activateVariant('B');
    expect(label('qaDocBtn')).toBe('Q&A Doc for Variant B');
    activateLog();
    expect(label('qaDocBtn')).toBe('Q&A Doc');
  });

  test('deleting the last variant takes the qualifier back off', () => {
    loadQuiz(1, { A: [{ id: 0 }] });
    activateVariant('A');
    expect(qualifier('answerGridBtn')).toBe('for all Variants');

    deleteVariant('A');

    expect(qualifier('answerGridBtn')).toBe('');
    expect(qualifier('qaDocBtn')).toBe('');
  });

  test('creating a variant qualifies the grid without a reload', () => {
    loadQuiz(1);
    expect(qualifier('answerGridBtn')).toBe('');

    (document.getElementById('variantName') as HTMLInputElement).value = 'A';
    (document.getElementById('variantShuffleQuestions') as HTMLInputElement).checked = false;
    createVariant();

    expect(qualifier('answerGridBtn')).toBe('for all Variants');
  });

  test('a variant name is shown as text, never as markup', () => {
    // The qualifier is written as HTML (t() escapes the name into it), so a
    // name typed by the teacher must not be able to inject an element.
    loadQuiz(1, { '<b>B</b>': [{ id: 0 }] });
    activateVariant('<b>B</b>');

    expect(qualifier('questionsDocBtn')).toBe('for Variant <b>B</b>');
    expect(button('questionsDocBtn').querySelector('b')).toBeNull();
  });

  test('switching the language re-translates the whole row', () => {
    loadQuiz(2, { A: [{ id: 0 }, { id: 1 }], B: [{ id: 1 }, { id: 0 }] });
    activateVariant('B');

    switchTo('es');
    expect(getLocale()).toBe('es');
    const es = rowStrings('es', 'B');
    expect(document.querySelector('.document-group .group-label')!.textContent).toBe(es.generate);
    expect(label('questionsDocBtn')).toBe(`${es.questionsDoc} ${es.forVariant}`);
    expect(label('answerGridBtn')).toBe(`${es.answerGrid} ${es.forAllVariants}`);

    switchTo('fr');
    const fr = rowStrings('fr', 'B');
    expect(document.querySelector('.document-group .group-label')!.textContent).toBe(fr.generate);
    expect(label('qaDocBtn')).toBe(`${fr.qaDoc} ${fr.forVariant}`);
    // Back to the form the qualifier has nothing to say about.
    activateLog();
    expect(label('qaDocBtn')).toBe(fr.qaDoc);
  });
});
