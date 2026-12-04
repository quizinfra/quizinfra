// End-to-end wiring test for the document-generation row in the deployable
// artifact (docs/index.html), companion to shippedVariantWiring.test.ts.
//
// The component suite covers what the row should say and what the CSV
// should look like; this proves the *shipped page* is wired to it. Two bug
// classes live here that no component test can see:
//
//  1. The row's names and the "Generate" verb are static markup carrying
//     data-i18n indices. If the build's locale index drifted, the shipped
//     page would render the wrong words — so the expectations below are read
//     from the src locale files, which singlefile.test.ts already proves are
//     what the artifact ships as flat positional arrays.
//  2. The buttons reach the bundle through inline on* attributes. The
//     component realm cannot compile those (see shippedVariantWiring.test.ts),
//     so the download the Answer Grid button starts — Blob, filename, MIME
//     type and the object URL's lifetime — has never been exercised by a real
//     click anywhere but here.

import { describe, expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

import enLocale from '../../src/i18n/locales/en.json';
import esLocale from '../../src/i18n/locales/es.json';
import frLocale from '../../src/i18n/locales/fr.json';

const ARTIFACT_PATH = join(process.cwd(), 'docs', 'index.html');
const html = existsSync(ARTIFACT_PATH) ? readFileSync(ARTIFACT_PATH, 'utf8') : null;

const actions = (locale: any) => locale.actions as Record<string, string>;
const variants = (locale: any) => locale.variants as Record<string, string>;

/** A v1 document: three two-option questions, one correct option each. */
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
function loadShippedApp() {
  expect(html, 'docs/index.html is missing; run `npm run build`').not.toBeNull();
  const dom = new JSDOM(html as string, {
    runScripts: 'dangerously',
    url: 'http://localhost/',
  });
  const win = dom.window as any;
  win.toasts = [];
  win.alert = (msg: string) => win.toasts.push(String(msg));
  // Capture the download instead of letting jsdom try to navigate to it. The
  // anchor's click is reached through the prototype chain, so patching the
  // anchor prototype leaves the page's <button> clicks alone.
  win.__downloads = [] as any[];
  win.__revoked = [] as string[];
  win.URL.createObjectURL = (blob: any) => {
    win.__downloads.push({ blob, url: 'blob:shipped' });
    return 'blob:shipped';
  };
  win.URL.revokeObjectURL = (url: string) => win.__revoked.push(url);
  win.HTMLAnchorElement.prototype.click = function (this: any) {
    win.__downloads.at(-1).download = this.getAttribute('download');
  };
  win.localStorage.setItem('quizData', seedDocument());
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

const DOCUMENT_BUTTON_IDS = ['questionsDocBtn', 'qaDocBtn', 'answerGridBtn'];

/** How the shipped row reads: name plus qualifier, exactly as it is spoken. */
function rowLabel(win: any, id: string) {
  return win.document.getElementById(id)!.textContent!.trim();
}

/** Load the seed document through the page's own Load Progress button. */
function loadSeed(win: any) {
  click(win, 'Load Progress');
}

/** Create a form through the page's own Create Variant button. */
function createShippedVariant(win: any, name: string, { questions = false, answers = true } = {}) {
  // The shuffle is the app's only use of Math.random, and Fisher-Yates with
  // a zero draw always reverses a two-option order. Pinning it makes the
  // answer key in the CSV something we can write out literally.
  win.Math.random = () => 0;
  win.document.getElementById('variantName').value = name;
  win.document.getElementById('variantShuffleQuestions').checked = questions;
  win.document.getElementById('variantShuffleAnswers').checked = answers;
  click(win, 'Create Variant');
}

/** Read a captured Blob's text, through the shipped realm's own FileReader. */
function readBlob(win: any, blob: any): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new win.FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

async function clickAndCaptureCsv(win: any, text: string) {
  win.__downloads.length = 0;
  click(win, text);
  expect(win.__downloads.length, `${text} started no download`).toBe(1);
  const download = win.__downloads[0];
  return { download, csv: await readBlob(win, download.blob) };
}

describe('shipped artifact: the document row is wired', () => {
  test('an empty page already names each artifact once', () => {
    const win = loadShippedApp();
    const en = actions(enLocale);

    // The verb lives outside the buttons, and it arrives through a
    // data-i18n index: a drifted index would print some other word here.
    const group = win.document.querySelector('.document-group');
    expect(group.querySelector('.group-label')!.textContent).toBe(en.generate);
    for (const id of DOCUMENT_BUTTON_IDS) {
      expect(group.contains(win.document.getElementById(id))).toBe(true);
    }
    expect(rowLabel(win, 'questionsDocBtn')).toBe(en.questions_doc);
    expect(rowLabel(win, 'qaDocBtn')).toBe(en.qa_doc);
    expect(rowLabel(win, 'answerGridBtn')).toBe(en.answer_grid);

    // With nothing loaded there is no form to name, so no qualifier shows.
    for (const id of DOCUMENT_BUTTON_IDS) {
      expect(
        win.document.getElementById(id)!.querySelector('.doc-qualifier')!.hidden,
        id
      ).toBe(true);
    }
  });

  test('the main view names no variant; a form on screen names itself', () => {
    const win = loadShippedApp();
    const en = actions(enLocale);
    loadSeed(win);

    expect(rowLabel(win, 'questionsDocBtn')).toBe(en.questions_doc);
    expect(rowLabel(win, 'answerGridBtn')).toBe(en.answer_grid);

    createShippedVariant(win, 'A');

    // Creating a form activates it, so the two per-form documents now say
    // which form they print and the grid says it covers all of them.
    expect(rowLabel(win, 'questionsDocBtn')).toBe(`${en.questions_doc} ${en.for_variant.replace('{{variant}}', 'A')}`);
    expect(rowLabel(win, 'qaDocBtn')).toBe(`${en.qa_doc} ${en.for_variant.replace('{{variant}}', 'A')}`);
    expect(rowLabel(win, 'answerGridBtn')).toBe(`${en.answer_grid} ${en.for_all_variants}`);

    // Back at the log: the qualifier that followed the form is taken off.
    win.activateLog();
    expect(rowLabel(win, 'qaDocBtn')).toBe(en.qa_doc);
    expect(rowLabel(win, 'answerGridBtn')).toBe(`${en.answer_grid} ${en.for_all_variants}`);
  });

  test('the Answer Grid button really downloads the answer key', async () => {
    const win = loadShippedApp();
    const en = actions(enLocale);
    const enVariants = variants(enLocale);
    loadSeed(win);
    createShippedVariant(win, 'A');

    const { download, csv } = await clickAndCaptureCsv(win, 'Answer Grid for all Variants');

    expect(download.download).toBe('seed_answers.csv');
    expect(download.blob.type).toBe('text/csv');
    // Every form the quiz has, each read in its own order: this form
    // shuffles its two options, so the correct letter is the other way
    // round from the log's. (The log itself is only a row when there is
    // no form at all — see the last test.)
    expect(csv).toBe([
      `${enVariants.col_variant},1,1,2,2,3,3`,
      ',A,B,A,B,A,B',
      'A,0,1,1,0,0,1',
    ].join('\n'));
    // The blob URL is handed back once the download has started.
    expect(win.__revoked).toEqual([download.url]);
  });

  test('the grid covers every form whatever form is on screen', async () => {
    const win = loadShippedApp();
    const enVariants = variants(enLocale);
    loadSeed(win);
    createShippedVariant(win, 'A');
    createShippedVariant(win, 'B', { questions: true, answers: false });

    // Reading the page from form B's view cannot narrow the file: it is the
    // answer key for the whole quiz, always.
    expect(rowLabel(win, 'qaDocBtn')).toContain('B');
    const { csv } = await clickAndCaptureCsv(win, 'Answer Grid for all Variants');

    expect(csv.split('\n').map(line => line.split(',')[0])).toEqual([
      enVariants.col_variant, '', 'A', 'B',
    ]);
  });

  test('a quiz with no forms still downloads a gradeable grid', async () => {
    const win = loadShippedApp();
    const en = actions(enLocale);
    const enVariants = variants(enLocale);
    loadSeed(win);

    // No forms exist, so the button carries no qualifier and the log is the
    // only row in the file.
    const { download, csv } = await clickAndCaptureCsv(win, en.answer_grid);

    expect(download.download).toBe('seed_answers.csv');
    expect(csv).toBe([
      `${enVariants.col_variant},1,1,2,2,3,3`,
      ',A,B,A,B,A,B',
      `${enVariants.log_name},1,0,0,1,1,0`,
    ].join('\n'));
  });

  test('the language switcher re-translates the row, qualifiers included', () => {
    const win = loadShippedApp();
    const es = actions(esLocale);
    const fr = actions(frLocale);
    loadSeed(win);
    createShippedVariant(win, 'A');

    const select = win.document.getElementById('langSwitcherSelect');
    expect(select, 'the shipped page mounted no language switcher').not.toBeNull();

    select.value = 'es';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    // The qualifier is runtime text, so it follows the locale too.
    expect(rowLabel(win, 'questionsDocBtn')).toBe(`${es.questions_doc} ${es.for_variant.replace('{{variant}}', 'A')}`);
    expect(rowLabel(win, 'answerGridBtn')).toBe(`${es.answer_grid} ${es.for_all_variants}`);

    select.value = 'fr';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    expect(rowLabel(win, 'qaDocBtn')).toBe(`${fr.qa_doc} ${fr.for_variant.replace('{{variant}}', 'A')}`);

    // A French page grades with a French header row.
    return clickAndCaptureCsv(win, `${fr.answer_grid} ${fr.for_all_variants}`).then(({ csv }) => {
      expect(csv.split('\n')[0]).toBe(`${variants(frLocale).col_variant},1,1,2,2,3,3`);
    });
  });
});
