// End-to-end wiring test for the tags editor in the deployable artifact
// (docs/index.html), companion to shippedVariantWiring.test.ts.
//
// The component suite proved the tag logic; this proves the *shipped
// page* is wired to it — the bug class where docs/index.html drifts from
// src/ (a hand-edited artifact, or a build that missed the template
// change) is exactly what a component test cannot see. Here the Add Tag
// button is static markup, so its click really fires the bundle's
// handler; the rows it inserts have no inline handlers, so typing and
// deleting reach the app through the same delegated listeners a real
// browser relies on. Everything is asserted through the UI's vocabulary
// (rows on screen, the warning that appears, what Save Progress writes),
// not through any internal field names.

import { describe, expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

const ARTIFACT_PATH = join(process.cwd(), 'docs', 'index.html');
const html = existsSync(ARTIFACT_PATH) ? readFileSync(ARTIFACT_PATH, 'utf8') : null;

function loadShippedApp() {
  expect(html, 'docs/index.html is missing; run `npm run build`').not.toBeNull();
  const dom = new JSDOM(html as string, {
    runScripts: 'dangerously',
    url: 'http://localhost/',
  });
  const win = dom.window as any;
  win.toasts = [];
  win.alert = (msg: string) => win.toasts.push(String(msg));
  return win;
}

function button(win: any, text: string): any {
  const matches = Array.from(win.document.querySelectorAll('button') as any[])
    .filter(el => (el.textContent ?? '').trim() === text);
  expect(matches.length, `expected exactly one "${text}" button, found ${matches.length}`).toBe(1);
  return matches[0];
}

function click(win: any, text: string) {
  button(win, text).click();
}

/** The tags group as shipped: a create row over a read-only table. */
const tagsTable = (win: any) => win.document.getElementById('tagsTable');
const tagRows = (win: any) => Array.from(win.document.querySelectorAll('#tagsTable tbody tr') as any[]);
const tagError = (win: any) => win.document.getElementById('tagsError');
const tagKeyBox = (win: any) => win.document.getElementById('tagKey');
const tagValueBox = (win: any) => win.document.getElementById('tagValue');
/** The text the read-only table shows for each committed row. */
const tagKeyCells = (win: any) =>
  Array.from(win.document.querySelectorAll('#tagsTable .tag-key') as any[])
    .map(cell => cell.textContent);

/** Type into a box the way a browser would: value, then a bubbling input. */
function type(win: any, box: any, value: string) {
  box.value = value;
  box.dispatchEvent(new win.Event('input', { bubbles: true }));
}

/** Fill the create row and commit it with the Add Tag button. */
function addTagRow(win: any, key: string, value: string) {
  type(win, tagKeyBox(win), key);
  type(win, tagValueBox(win), value);
  click(win, 'Add Tag');
}

function saved(win: any) {
  click(win, 'Save Progress');
  const raw = win.localStorage.getItem('quizData');
  expect(typeof raw, 'Save Progress wrote nothing').toBe('string');
  return JSON.parse(raw);
}

describe('shipped artifact: the tags editor is wired', () => {
  test('the page carries the tags markup between Date and the questions', () => {
    const win = loadShippedApp();
    const doc = win.document;
    expect(doc.getElementById('tagsTable')).not.toBeNull();
    expect(doc.getElementById('tagsError')).not.toBeNull();
    const add = doc.getElementById('addTagBtn');
    expect(add, 'Add Tag button is missing from the shipped page').not.toBeNull();
    // Its click names a handler the shipped bundle really exposes.
    expect(add.getAttribute('onclick')).toContain('addTag(');
    expect(typeof win.addTag).toBe('function');
    // Placed where the teacher expects it: under the Date field, above
    // the question list (document order, not pixel order).
    const { quizDate, tagsTable: table, questionsContainer } = {
      quizDate: doc.getElementById('quizDate'),
      tagsTable: doc.getElementById('tagsTable'),
      questionsContainer: doc.getElementById('questionsContainer'),
    };
    const follows = (a: any, b: any) =>
      (a.compareDocumentPosition(b) & win.Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(quizDate, table), 'tags table must sit below the Date field').toBe(true);
    expect(follows(table, questionsContainer), 'tags table must sit above the questions').toBe(true);
  });

  test('a tag typed into the page lands in the file Save Progress writes', () => {
    const win = loadShippedApp();
    addTagRow(win, 'unit', 'Amphibians');
    addTagRow(win, 'difficulty', 'easy');

    // The teacher sees two rows...
    expect(tagRows(win)).toHaveLength(2);
    // ...and the save carries exactly what the boxes hold. If the
    // artifact ever drifts from src (hand-edit, stale build) this is the
    // assertion that fails, because the click path runs the shipped
    // bundle end to end.
    expect(saved(win).tags).toEqual({ unit: 'Amphibians', difficulty: 'easy' });
  });

  test('a duplicated Key is prevented on the page itself', () => {
    const win = loadShippedApp();
    addTagRow(win, 'unit', 'Frogs');

    // The moment the Key box duplicates a committed Key, the box turns red,
    // #tagsError names it, and Add Tag disables, so the bag can never hold
    // a duplicate — no popup, no bad row.
    type(win, tagKeyBox(win), 'unit');
    const err = tagError(win);
    expect(err.hidden, 'no warning shown for a duplicated Key').toBe(false);
    expect(err.textContent).toContain('unit');
    expect(tagKeyBox(win).classList.contains('kt-key-duplicate')).toBe(true);
    expect((win.document.getElementById('addTagBtn') as any).disabled).toBe(true);

    // The disabled button cannot add it; fixing the Key clears the flag.
    click(win, 'Add Tag');
    expect(tagRows(win)).toHaveLength(1);
    type(win, tagKeyBox(win), 'species');
    type(win, tagValueBox(win), 'Toads');
    expect(tagError(win).hidden).toBe(true);
    click(win, 'Add Tag');
    expect(saved(win).tags).toEqual({ unit: 'Frogs', species: 'Toads' });
  });

  test('Delete Tag removes the row and the tag leaves the save', () => {
    const win = loadShippedApp();
    addTagRow(win, 'unit', 'Frogs');
    addTagRow(win, 'habitat', 'Pond');

    // The glyph is dynamically inserted; its click travels the same
    // delegated path a real browser uses.
    tagRows(win)[0].querySelector('.variant-delete-btn').click();

    expect(tagRows(win)).toHaveLength(1);
    expect(tagKeyCells(win)).toEqual(['habitat']);
    expect(saved(win).tags).toEqual({ habitat: 'Pond' });
  });

  test('Clear Quiz hides the table, and Load brings the bag back', () => {
    const win = loadShippedApp();
    addTagRow(win, 'unit', 'Rocks');
    click(win, 'Save Progress');

    click(win, 'Clear Quiz');
    expect(tagRows(win)).toHaveLength(0);
    expect(tagsTable(win).hidden).toBe(true);

    click(win, 'Load Progress');
    expect(tagRows(win)).toHaveLength(1);
    expect(tagKeyCells(win)).toEqual(['unit']);
    expect((win.document.querySelector('#tagsTable .tag-value') as any).textContent).toBe('Rocks');
  });
});
