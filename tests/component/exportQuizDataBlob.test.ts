import { describe, test, vi, expect } from 'vitest';

function setupDOM() {
  document.body.innerHTML = `
    <input id="quizTitle" value="Exported" />
    <input id="teacherName" value="T" />
    <input id="quizDate" value="2023" />
    <textarea id="instructions">Inst</textarea>
  `;
}

describe('Export Quiz Data uses Blob URL', () => {
  test('creates Blob URL and revokes it', async () => {
    setupDOM();
    // Dynamically import after DOM is ready to avoid JSON import errors
    const ui = await import('../../src/ui.js');
    const { exportQuizData, getQuizData } = ui;

    const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test' as any);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    exportQuizData();

    expect(createObjectURLSpy).toHaveBeenCalled();
    const blobArg = createObjectURLSpy.mock.calls[0][0];
    expect(blobArg instanceof Blob).toBe(true);
    // Verify Blob content
    const reader = new FileReader();
    const promise = new Promise<string>((resolve) => {
      reader.onload = () => resolve(reader.result as string);
    });
    reader.readAsText(blobArg);
    const text = await promise;
    const parsed = JSON.parse(text);
    const expectedObj = { schemaVersion: 2, ...getQuizData() };
    expect(parsed).toEqual(expectedObj);
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeSpy).toHaveBeenCalledWith('blob:test');
  });
});
