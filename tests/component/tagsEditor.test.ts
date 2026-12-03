// The tags editor, tested through what the teacher touches: the create row
// (a Key box, a Value box and the Add Tag button), the read-only table's
// Delete glyph, and the live duplicate-Key warning. Assertions go through
// the UI's own vocabulary — the text the table shows and the payload the app
// produces when it saves or exports — not through any internal field layout,
// so a data-model refactoring (renaming the bag, changing its shape on the
// wire) keeps these green as long as the buttons keep working.
//
// The table is read-only by design: the teacher commits a row from the
// create row, and changes a committed row only by deleting and re-adding it.

import { describe, expect, test, vi } from "vitest";
import { fireEvent } from "@testing-library/dom";

import {
  addTag,
  clearQuiz,
  deleteTag,
  exportQuizData,
  getQuizData,
  setQuizData,
} from "../../src/ui.js";

/** The tags group as the shipped page has it: a create row over a table. */
function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle" value="" />
    <input id="teacherName" value="" />
    <textarea id="instructions"></textarea>
    <input id="quizDate" value="" />
    <div id="tagsGroup">
      <div id="tagsCreateRow">
        <input id="tagKey" type="text" />
        <input id="tagValue" type="text" />
        <button id="addTagBtn">Add Tag</button>
      </div>
      <table id="tagsTable" class="variant-table tags-table" hidden></table>
      <p id="tagsError" class="kt-error" role="alert" hidden></p>
    </div>
    <div id="questionsContainer"></div>
  `;
  resetState();
}

/** Reset the shared module state between tests. */
function resetState() {
  setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [], tags: {} });
}

const table = () => document.getElementById("tagsTable") as unknown as HTMLElement;
const keyBox = () => document.getElementById("tagKey") as unknown as HTMLInputElement;
const valueBox = () => document.getElementById("tagValue") as unknown as HTMLInputElement;
const addBtn = () => document.getElementById("addTagBtn") as unknown as HTMLButtonElement;
const error = () => document.getElementById("tagsError") as unknown as HTMLElement;
const rows = () => Array.from(document.querySelectorAll("#tagsTable tbody tr"));
const rowKey = (i: number) => rows()[i].querySelector(".tag-key")?.textContent;
const rowValue = (i: number) => rows()[i].querySelector(".tag-value")?.textContent;

/** Type into a box like a user would: set the value, then fire input. */
function typeIn(box: HTMLElement, value: string) {
  (box as HTMLInputElement).value = value;
  fireEvent.input(box);
}

/** Fill the create row and commit it the way the Add Tag button does. */
function commitTag(key: string, value: string) {
  typeIn(keyBox(), key);
  typeIn(valueBox(), value);
  addTag();
}

describe("tags editor: the buttons", () => {
  test("Add Tag commits the create row as a read-only table row", () => {
    setupDOM();
    expect(table().hidden).toBe(true);

    commitTag("unit", "Amphibians");

    expect(table().hidden).toBe(false);
    expect(rows()).toHaveLength(1);
    // The row shows what was typed, as plain read-only cells, plus the same
    // delete glyph the variants table uses.
    expect(rowKey(0)).toBe("unit");
    expect(rowValue(0)).toBe("Amphibians");
    expect(rows()[0].querySelector("input")).toBeNull();
    expect(rows()[0].querySelector(".variant-delete-btn")).not.toBeNull();
    // The table reads as a table: Key / Value / Actions under headers.
    const headers = Array.from(document.querySelectorAll("#tagsTable thead th"))
      .map(th => th.textContent);
    expect(headers).toEqual(["Key", "Value", "Actions"]);
    // The create row is cleared for the next tag.
    expect(keyBox().value).toBe("");
    expect(valueBox().value).toBe("");
  });

  test("what the teacher commits is what a save/export carries", () => {
    setupDOM();
    commitTag("unit", "Amphibians");
    commitTag("difficulty", "easy");

    expect(getQuizData().tags).toEqual({ unit: "Amphibians", difficulty: "easy" });
  });

  test("the Export button's file carries the committed tags", async () => {
    setupDOM();
    commitTag("unit", "Frogs");
    commitTag("habitat", "Pond");

    let blob: any = null;
    const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(((b: any) => {
      blob = b;
      return "blob:tag-test";
    }) as any);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    exportQuizData();
    createSpy.mockRestore();
    clickSpy.mockRestore();

    expect(blob instanceof Blob).toBe(true);
    // jsdom's Blob has neither .text() nor fetch support here; read it
    // the same way exportQuizDataBlob.test.ts does.
    const wire = JSON.parse(await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(blob);
    }));
    // What the teacher committed is what the downloaded file holds —
    // whatever internal shape that took, the file is the contract.
    expect(wire.tags).toEqual({ unit: "Frogs", habitat: "Pond" });
    expect(wire.schemaVersion).toBeDefined();
  });

  test("deleting the last row hides the table and drops the tag", () => {
    setupDOM();
    commitTag("unit", "Frogs");
    expect(getQuizData().tags).toEqual({ unit: "Frogs" });

    fireEvent.click(rows()[0].querySelector(".variant-delete-btn") as Element);

    expect(rows()).toHaveLength(0);
    expect(table().hidden).toBe(true);
    expect(getQuizData().tags).toEqual({});
  });

  test("deleting one of several rows keeps the others", () => {
    setupDOM();
    commitTag("unit", "Frogs");
    commitTag("habitat", "Pond");

    fireEvent.click(rows()[0].querySelector(".variant-delete-btn") as Element);

    expect(rows().map((_, i) => rowKey(i))).toEqual(["habitat"]);
    expect(getQuizData().tags).toEqual({ habitat: "Pond" });
  });

  test("Clear Quiz empties the table and the bag", () => {
    setupDOM();
    commitTag("unit", "Frogs");
    clearQuiz();
    expect(rows()).toHaveLength(0);
    expect(table().hidden).toBe(true);
    expect(getQuizData().tags).toEqual({});
  });

  test("loading a quiz renders one read-only row per tag, verbatim", () => {
    setupDOM();
    setQuizData({
      title: "", teacherName: "", instructions: "", date: "", questions: [],
      tags: { unit: "Amphibians", difficulty: "easy" },
    });
    expect(table().hidden).toBe(false);
    expect(rows().map((_, i) => rowKey(i))).toEqual(["unit", "difficulty"]);
    expect(rows().map((_, i) => rowValue(i))).toEqual(["Amphibians", "easy"]);

    // And an empty bag renders nothing at all.
    setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [], tags: {} });
    expect(rows()).toHaveLength(0);
    expect(table().hidden).toBe(true);
  });

  test("an empty Key is not something the Add Tag button will add", () => {
    setupDOM();
    commitTag("unit", "Frogs");

    // Walk away from the create row without a Key: Add Tag is a no-op, the
    // bag is unchanged, and no warning appears.
    typeIn(keyBox(), "");
    typeIn(valueBox(), "leftover");
    addTag();

    expect(getQuizData().tags).toEqual({ unit: "Frogs" });
    expect(rows()).toHaveLength(1);
    expect(error().hidden).toBe(true);
  });

  test("a duplicate Key is prevented before it can ever reach the table", () => {
    setupDOM();
    commitTag("unit", "Frogs");
    commitTag("habitat", "Pond");

    // As soon as the Key box duplicates a committed Key, the box turns red,
    // the warning names it, and Add Tag disables.
    typeIn(keyBox(), "unit");
    expect(error().hidden).toBe(false);
    expect(error().textContent).toContain("unit");
    expect(keyBox().classList.contains("kt-key-duplicate")).toBe(true);
    expect(addBtn().disabled).toBe(true);

    // The disabled button cannot create a second "unit", so the table never
    // holds a duplicate. Duplicated *values* would be fine; only Key is judged.
    addTag();
    expect(error().textContent).not.toContain("Frogs");
    expect(rows().map((_, i) => rowKey(i))).toEqual(["unit", "habitat"]);
    expect(getQuizData().tags).toEqual({ unit: "Frogs", habitat: "Pond" });
  });

  test("editing away a duplicate re-enables Add Tag", () => {
    setupDOM();
    commitTag("unit", "Frogs");

    typeIn(keyBox(), "unit");
    expect(error().hidden).toBe(false);
    expect(addBtn().disabled).toBe(true);

    typeIn(keyBox(), "species");
    typeIn(valueBox(), "Toads");

    expect(error().hidden).toBe(true);
    expect(keyBox().classList.contains("kt-key-duplicate")).toBe(false);
    expect(addBtn().disabled).toBe(false);

    addTag();
    expect(getQuizData().tags).toEqual({ unit: "Frogs", species: "Toads" });
  });

  test("pressing Enter in the create row adds the tag and returns to the Key box", () => {
    setupDOM();
    // A teacher rattling off tags: fill Key, Tab to Value, press Enter. The
    // tag is committed and the cursor lands back on the Key box, blank, so
    // the next tag can be typed immediately.
    typeIn(keyBox(), "unit");
    typeIn(valueBox(), "Frogs");
    fireEvent.keyDown(valueBox(), { key: "Enter" });

    expect(getQuizData().tags).toEqual({ unit: "Frogs" });
    expect(rows()).toHaveLength(1);
    expect(keyBox().value).toBe("");
    expect(document.activeElement).toBe(keyBox());

    // A duplicate Key is prevented the same way the button is: Enter is a
    // no-op and the cursor does not jump.
    typeIn(keyBox(), "unit");
    fireEvent.keyDown(keyBox(), { key: "Enter" });
    expect(getQuizData().tags).toEqual({ unit: "Frogs" });
    expect(rows()).toHaveLength(1);
  });

  test("tags ride a save/load cycle without the teacher re-typing them", () => {
    setupDOM();
    commitTag("unit", "Rocks");
    commitTag("era", "Cambrian");
    const typed = { ...getQuizData().tags };

    // Same in-memory round trip the Load Progress button performs.
    const saved = getQuizData();
    clearQuiz();
    setQuizData(saved);

    expect(rows().map((_, i) => rowKey(i))).toEqual(["unit", "era"]);
    expect(rows().map((_, i) => rowValue(i))).toEqual([typed.unit, typed.era]);
  });

  test("deleteTag by key removes a row without any other interaction", () => {
    setupDOM();
    commitTag("unit", "Frogs");
    commitTag("habitat", "Pond");

    deleteTag("unit");

    expect(rows().map((_, i) => rowKey(i))).toEqual(["habitat"]);
    expect(getQuizData().tags).toEqual({ habitat: "Pond" });
  });
});
