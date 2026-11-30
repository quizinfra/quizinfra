// The `variants` registry is DATA-ONLY for now (the variant editor UI
// is a separate workstream): the app must neither render nor destroy
// variants. These tests pin that contract, mirroring the tags ones: the
// shipped form exposes no variant UI, yet imported registries survive
// into state untouched — and onto the wire as far as WRITTEN_VERSION
// allows (while the writer is pinned behind the reader, v1 writes
// legitimately carry no variants field; state itself always holds a
// well-typed registry).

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
  // quizData (including the variant registry) is module-level state
  // shared by every test in this file; reset it so runs are independent.
  setQuizData({ title: "", teacherName: "", instructions: "", date: "", questions: [], variants: {} });
}

describe("variants are carry-through data (no UI yet)", () => {
  test("the app exposes no variant editor surface", () => {
    setupDOM();
    // No markup, no window handlers: a future variant editor will add
    // its own tests; this one guards against accidentally shipping half
    // of one.
    expect(document.querySelector("#variantsContainer")).toBeNull();
    expect((window as any).addVariant).toBeUndefined();
    expect((window as any).removeVariant).toBeUndefined();
    expect((window as any).renderVariants).toBeUndefined();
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
