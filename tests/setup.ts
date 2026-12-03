import { vi } from 'vitest';

import { fireEvent, getByText } from '@testing-library/dom';
declare const global: any;

// Mock global alert so tests can spy on it.
(global as any).alert = vi.fn();

// Mock global confirm so tests can spy on it. jsdom's own confirm is a stub
// that always returns false, which would silently no-op every handler that
// gates itself behind a confirmation dialog.
(global as any).confirm = vi.fn(() => true);

// Mock URL.createObjectURL used by export/generate/print functions.
(global as any).URL.createObjectURL = vi.fn(() => 'blob:fake-url');

/** Helper to click a button by its visible text. */
export function clickButton(label: string) {
  fireEvent.click(getByText(document.body, label));
}
