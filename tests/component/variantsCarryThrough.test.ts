// The `variants` registry is DATA first: it must survive every path a
// quiz travels (import, export, save/load) untouched, whatever the UI
// does around it. The variant editor itself has its own tests (see
// variantsEditor.test.ts); what this file guards is the half of Design E
// that editor must never be able to undo — the registry is only ever
// written by create/delete/catch-up, never as a side effect of rendering
// or serialising, and the removed global shuffle buttons stay removed.
// As far as WRITTEN_VERSION allows (while the writer is pinned behind
// the reader, v1 writes legitimately carry no variants field; state
// itself always holds a well-typed registry).

import { describe, expect, test } from "vitest";
import {
  activateLog,
  activateVariant,
  clearQuiz,
  getQuizData,
  renderQuestions,
  setQuizData,
} from "../../src/ui.js";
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
  // quizData (including the variant registry) is module-level state
  // shared by every test in this file; reset it so runs are independent.
  setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [], variants: {} });
}

describe("variants are carry-through data the editor may not corrupt", () => {
  test("the editor exposes variant handlers and no in-place shuffles", () => {
    setupDOM();
    // The editor exists now: create, show, delete and re-roll are all
    // reachable. Catch-up is not one of them any more — every form holds
    // every live question, so there is nothing to catch up on. The global
    // "Shuffle Questions"/"Shuffle Answers" handlers are not reachable
    // either, and must not come back — they permuted the shared log,
    // which would leak one variant's shuffle into all of them. Bring
    // those names back and this test fails.
    for (const name of ["createVariant", "activateVariant", "deleteVariant", "reshuffleVariant"]) {
      expect(typeof (window as any)[name]).toBe("function");
    }
    for (const name of ["shuffleQuestions", "shuffleAnswers", "refreshVariant", "removeQuestionFromVariant"]) {
      expect((window as any)[name]).toBeUndefined();
    }
  });

  test("rendering a variant never rewrites the registry", () => {
    setupDOM();
    setQuizData({
      title: "", teacherName: "", instructions: "", date: "",
      questions: [{ text: "Q", answers: ["a", "b"], correctAnswers: [true, false], explanation: "", id: 0 }],
      variants: { a: [{ id: 0, answerOrder: [1, 0] }] },
    });
    const before = JSON.stringify(getQuizData().variants);

    // Looking at a variant is not an edit: no normalisation, no filled
    // defaults, no reordering sneaks in through the render path.
    activateVariant("a");
    renderQuestions();
    activateLog();
    renderQuestions();

    expect(JSON.stringify(getQuizData().variants)).toBe(before);
  });

  test("a variantless app still writes schema-valid files (empty registry in state)", () => {
    setupDOM();
    const payload = getQuizData();
    expect(payload.variants).toEqual({});
    expect(() => importQuiz(serializeQuiz(payload))).not.toThrow();
  });

  test("imported registries land in state verbatim, re-exported intact", () => {
    setupDOM();
    // Built via JSON.parse (like the real import path): a source-code
    // literal with a "__proto__" key would set the *prototype*, not
    // create an own property — only parsed data carries it ordinarily.
    const registry = JSON.parse(
      '{"__proto__":[{"id":0,"answerOrder":[1,0]}],"formato-a":[{"id":1,"answerOrder":[0,1]},{"id":0}]}'
    );
    setQuizData({
      title: "", teacherName: "", instructions: "", date: "",
      questions: [], variants: registry,
    });
    const variants = getQuizData().variants;
    expect(Object.keys(variants)).toEqual(["__proto__", "formato-a"]);
    expect(Object.getPrototypeOf(variants)).toBe(Object.prototype);
    // State carries the registry with the records intact (the sparse
    // record still has no answerOrder until a normalize touches it).
    expect(variants["formato-a"][1]).toEqual({ id: 0 });

    const wire = JSON.parse(serializeQuiz(getQuizData()));
    if (WRITTEN_VERSION === CURRENT_VERSION) {
      expect(Object.keys(wire.variants)).toEqual(["__proto__", "formato-a"]);
      expect(wire.variants["__proto__"]).toEqual([{ id: 0, answerOrder: [1, 0] }]);
      // normalize fills the absent answerOrder with the canonical order.
      expect(wire.variants["formato-a"][1]).toEqual({ id: 0, answerOrder: [] });
    } else {
      // Writer pinned behind the reader: the registry stays intact in
      // state but the v1 wire form has no variants field at all.
      expect(wire).not.toHaveProperty("variants");
    }
    expect(() => importQuiz(JSON.stringify(wire))).not.toThrow();
  });

  test("setQuizData without a registry and clearQuiz both yield the empty registry", () => {
    setupDOM();
    setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [] });
    expect(getQuizData().variants).toEqual({});

    setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [],
      variants: { "formato-x": [{ id: 0, answerOrder: [1, 0] }] } });
    clearQuiz();
    expect(getQuizData().variants).toEqual({});
  });

  test("variants survive a localStorage save/load cycle as far as the written version allows", () => {
    setupDOM();
    const registry = {
      "formato-a": [{ id: 0, answerOrder: [1, 0] }],
      "formato-b": [{ id: 0, answerOrder: [0, 1] }],
    };
    setQuizData({ title: "T", teacherName: "", instructions: "", date: "",
      questions: [], variants: registry });
    localStorage.setItem("quizData", serializeQuiz(getQuizData()));

    clearQuiz();
    expect(getQuizData().variants).toEqual({});

    const { data } = importQuiz(localStorage.getItem("quizData") as string);
    setQuizData(data);
    // Released: the registry comes back intact. Pinned behind the
    // reader: the save legitimately carried no variants, so state
    // lands on the empty-registry default.
    expect(getQuizData().variants).toEqual(
      WRITTEN_VERSION === CURRENT_VERSION ? registry : {}
    );
  });
});
