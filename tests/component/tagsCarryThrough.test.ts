// The `tags` bag is DATA first: whatever the tag editor does around it,
// an imported bag must survive every path a quiz travels (import, export,
// save/load) untouched. The editor itself has its own tests (see
// tagsEditor.test.ts); what this file guards is the half the editor must
// never be able to undo — the bag is carried through verbatim (down to a
// parsed "__proto__" key staying ordinary data), and every write stays
// schema-valid. As far as WRITTEN_VERSION allows (while the writer is
// pinned behind the reader, v1 writes legitimately carry no tags field;
// state itself always holds a well-typed bag).

import { describe, expect, test } from "vitest";
import { getQuizData, setQuizData, clearQuiz } from "../../src/ui.js";
import { serializeQuiz } from "../../src/quizData.js";
import { importQuiz, CURRENT_VERSION, WRITTEN_VERSION } from "../../src/schema/index.js";

function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle" value="" />
    <input id="teacherName" value="" />
    <textarea id="instructions"></textarea>
    <input id="quizDate" value="" />
    <div id="questionsContainer"></div>
  `;
  // quizData (including the tag bag) is module-level state shared by
  // every test in this file; reset it so runs are independent.
  setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [], tags: {} });
}

describe("tags are carry-through data the editor may not corrupt", () => {
  test("the tag editor exposes its handlers", () => {
    setupDOM();
    // The editor exists now: Add Tag and the row's Delete Tag glyph are
    // reachable (from the static onclick and the delegated click
    // listener respectively). Deleting either name breaks the shipped
    // page, so this pin says so.
    expect(typeof (window as any).addTag).toBe("function");
    expect(typeof (window as any).deleteTag).toBe("function");
  });

  test("a tagless app still writes schema-valid files (empty bag in state)", () => {
    setupDOM();
    const payload = getQuizData();
    expect(payload.tags).toEqual({});
    // The required-tags rule of v2 holds on every file this writes.
    expect(() => importQuiz(serializeQuiz(payload))).not.toThrow();
  });

  test("imported bags land in state verbatim, re-exported intact", () => {
    setupDOM();
    // Built via JSON.parse (like the real import path): a source-code
    // literal with a "__proto__" key would set the *prototype*, not
    // create an own property — only parsed data carries it ordinarily.
    const bag = JSON.parse('{"unit":"Amphibians","difficulty":"easy","__proto__":"inert"}');
    setQuizData({
      title: "", teacherName: "", instructions: "", date: "",
      questions: [], tags: bag,
    });
    const tags = getQuizData().tags;
    expect(Object.keys(tags)).toEqual(["unit", "difficulty", "__proto__"]);
    expect(Object.getPrototypeOf(tags)).toBe(Object.prototype);

    const wire = JSON.parse(serializeQuiz(getQuizData()));
    if (WRITTEN_VERSION === CURRENT_VERSION) {
      expect(Object.keys(wire.tags)).toEqual(["unit", "difficulty", "__proto__"]);
      expect(wire.tags["__proto__"]).toBe("inert");
    } else {
      // Writer pinned behind the reader: the bag stays intact in state
      // but the v1 wire form has no tags field at all.
      expect(wire).not.toHaveProperty("tags");
    }
    expect(() => importQuiz(JSON.stringify(wire))).not.toThrow();
  });

  test("setQuizData without a bag and clearQuiz both yield the empty bag", () => {
    setupDOM();
    setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [] });
    expect(getQuizData().tags).toEqual({});

    setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [],
      tags: { x: "y" } });
    clearQuiz();
    expect(getQuizData().tags).toEqual({});
  });

  test("tags survive a localStorage save/load cycle as far as the written version allows", () => {
    setupDOM();
    const bag = { "school-code": "ESC-0417", unit: "Amphibians" };
    setQuizData({ title: "T", teacherName: "", instructions: "", date: "",
      questions: [], tags: bag });
    localStorage.setItem("quizData", serializeQuiz(getQuizData()));

    clearQuiz();
    expect(getQuizData().tags).toEqual({});

    const { data } = importQuiz(localStorage.getItem("quizData") as string);
    setQuizData(data);
    // Released: the bag comes back intact. Pinned behind the reader:
    // the save legitimately carried no tags, so state lands on the
    // empty-bag default.
    expect(getQuizData().tags).toEqual(
      WRITTEN_VERSION === CURRENT_VERSION ? bag : {}
    );
  });
});
