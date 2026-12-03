// src/keyedTable.js
// The generic Key/Value table the tags section and the variants registry
// share. Both are "a create row on top, a read-only table below": the
// teacher fills a Key box plus whatever extra fields the row needs, clicks
// Create, and the value appears as an immutable row. Changing a row means
// deleting it and adding it again, so the rendered table is always exactly
// what was committed, never an in-progress edit.
//
// The widget owns the three behaviours that must be identical across the
// two tables so the UX reads as one component:
//
//   (a) the read-only table's chrome — a header row from `columnHeadings`,
//       one body row per item from `renderRow`, and a Delete glyph under a
//       final Actions column that every table gets for free;
//   (b) the live duplicate-Key guard — the moment the Key box holds a key
//       that already exists, the box turns red, the error element names
//       it, and the Create button disables. The table therefore can never
//       be handed a duplicate key, so there is nothing to flag after the
//       fact;
//   (c) delete-by-delegation — the Delete glyph carries no inline handler
//       (a dynamically inserted inline on* attribute is not reliably
//       compiled, in the browser or under jsdom; see tests/artifact); a
//       single document listener reaches every row, static or rendered.
//
// It deliberately never calls alert/confirm: creation is guarded against
// rather than confirmed, and deletion of one row is not the destructive,
// unrecoverable action a confirmation is for.
//
// All user-facing strings arrive already translated (the caller passes the
// result of t()); the widget is locale-agnostic and imports no i18n, so it
// stays independent of the build's key-indexing transform.

/** The class the Key box carries while it duplicates an existing key. */
export const KEY_DUPLICATE_CLASS = "kt-key-duplicate";
/** The class the shared error element carries. */
export const KEY_ERROR_CLASS = "kt-error";
/** The marker class a Delete glyph carries; the delegated click matches it. */
export const DELETE_BUTTON_CLASS = "kt-delete-btn";

/** Escape characters that are special in HTML text or attribute values. */
function escapeHTML(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A value for an inline on* attribute (JSON quote, then HTML-attribute safe). */
function handlerArg(value) {
  return escapeHTML(JSON.stringify(value));
}

/**
 * Build one keyed table and wire its delegated listeners. The element
 * lookups are lazy (by id, on every call) so a partial DOM — a component
 * test that mounts only part of the page — degrades quietly instead of
 * throwing, exactly like the section renderers this widget replaces.
 */
export function createKeyedTable(config) {
  const {
    keyInputId,
    createButtonId,
    tableId,
    errorId,
    existingKeys,
    duplicateMessage,
    create,
    getRows,
    renderRow,
    columnHeadings,
    onDelete,
    isKeyUsable = key => key !== "",
    rowClass = () => "",
    renderHeadRow = null,
    hideTable = () => false,
    deleteGlyph = "×",
    deleteTooltip = () => "",
    submitOnEnter = [],
  } = config;

  const byId = id => (id ? document.getElementById(id) : null);
  const keyInput = () => byId(keyInputId);
  const createButton = () => byId(createButtonId);
  const table = () => byId(tableId);
  const errorElement = () => byId(errorId);

  /** The Key box's trimmed current value ("" when the box is absent). */
  function currentKey() {
    const box = keyInput();
    return box === null ? "" : box.value.trim();
  }

  /**
   * The live duplicate guard. Runs on every keystroke in the Key box (the
   * delegated `input` listener below) and after every render, so the
   * Create button's disabled state always agrees with the Key box the
   * teacher is looking at and with the keys already in the table.
   */
  function refreshGuard() {
    const box = keyInput();
    if (box === null) return;
    const key = currentKey();
    const duplicate = key !== "" && existingKeys().includes(key);
    box.classList.toggle(KEY_DUPLICATE_CLASS, duplicate);

    // A duplicate disables the button outright; an unusable (e.g. empty,
    // for tags) key does too. The variant table passes isKeyUsable ()=>true
    // so its empty-name "next free letter" behaviour stays clickable.
    const button = createButton();
    if (button !== null) {
      button.disabled = duplicate || !isKeyUsable(key);
    }

    const error = errorElement();
    if (error !== null) {
      if (duplicate) {
        // duplicateMessage runs through t(), which HTML-escapes the
        // interpolated key, so innerHTML is the safe sink here.
        error.innerHTML = duplicateMessage(key);
        error.hidden = false;
      } else {
        error.hidden = true;
        error.innerHTML = "";
      }
    }
  }

  /** One read-only body row: the caller's cells plus the shared Delete glyph. */
  function rowHTML(row) {
    const { key, cells, actions = "" } = renderRow(row);
    const keyArg = handlerArg(key);
    const hint = escapeHTML(deleteTooltip());
    const deleteButton =
      `<button type="button" class="variant-icon-btn variant-delete-btn ${DELETE_BUTTON_CLASS}" ` +
      `title="${hint}" aria-label="${hint}" data-key="${escapeHTML(String(key))}" ` +
      `data-keyed-table="${keyArg}">${escapeHTML(deleteGlyph)}</button>`;
    const rowClasses = rowClass(row);
    return (
      `<tr${rowClasses ? ` class="${escapeHTML(rowClasses)}"` : ""} ` +
      `data-key="${escapeHTML(String(key))}">` +
      `${cells}<td class="variant-actions">${actions}${deleteButton}</td></tr>`
    );
  }

  /** The Actions-column header cell, always present. */
  function actionsHeadingCell() {
    return `<th>${escapeHTML(columnHeadings().actions)}</th>`;
  }

  /**
   * Redraw the table from the committed rows. `hideTable()` renders an
   * empty (hidden) table when the whole section is meaningless — e.g. the
   * variant registry on a page with no questions and no forms, where a
   * table reading "Main" on a blank page would be noise.
   */
  function render() {
    const element = table();
    if (element === null) return;
    if (hideTable()) {
      element.innerHTML = "";
      element.hidden = true;
      refreshGuard();
      return;
    }
    const rows = getRows();
    const headRow = renderHeadRow === null ? "" : renderHeadRow();
    if (rows.length === 0 && headRow === "") {
      element.innerHTML = "";
      element.hidden = true;
      refreshGuard();
      return;
    }
    const headings = columnHeadings().columns
      .map(label => `<th>${escapeHTML(label)}</th>`)
      .join("");
    const body = rows.map(row => rowHTML(row)).join("");
    element.innerHTML =
      `<thead><tr>${headings}${actionsHeadingCell()}</tr></thead>` +
      `<tbody>${headRow}${body}</tbody>`;
    element.hidden = false;
    refreshGuard();
  }

  /**
   * The Create click path: guard against a duplicate/unusable key (the
   * button is already disabled for those, but a direct call from a test or
   * a stale click must not create one either), then hand the read state to
   * `onCreate`. Returns whether a row was created.
   */
  function createItem() {
    const key = currentKey();
    if (key !== "" && existingKeys().includes(key)) {
      refreshGuard();
      return false;
    }
    if (!isKeyUsable(key)) return false;
    const state = create.readState();
    if (state === null || state === undefined) return false;
    create.commit(state);
    render();
    return true;
  }

  /** Remove the row whose key is `key` (the Delete glyph's delegated click). */
  function removeItem(key) {
    if (onDelete(key) === false) return false;
    render();
    return true;
  }

  // The two delegated listeners. Attached once, when the widget is built
  // (ui.js builds it at module load, once per realm). They are scoped to
  // this widget's elements so the two tables coexist on one document.
  if (typeof document !== "undefined") {
    document.addEventListener("input", event => {
      const box = event.target;
      if (box && box.id && box.id === keyInputId) refreshGuard();
    });

    document.addEventListener("click", event => {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      const button = target.closest(`.${DELETE_BUTTON_CLASS}`);
      if (button === null) return;
      // Only react to a glyph that belongs to this table, so a click in
      // the tags table never reaches the variants table's handler.
      const owner = table();
      if (owner === null || !owner.contains(button)) return;
      removeItem(button.getAttribute("data-key"));
    });

    // Enter in one of the create row's fields adds the item and returns the
    // cursor to the Key box, so several rows can be entered from the keyboard
    // without reaching for the Create button. The create path is the same
    // guarded one as the button, so a duplicate/blank key is a no-op.
    if (submitOnEnter.length > 0) {
      document.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        const box = event.target;
        if (!box || !box.id || !submitOnEnter.includes(box.id)) return;
        event.preventDefault();
        if (createItem()) {
          const box2 = keyInput();
          if (box2 !== null && typeof box2.focus === "function") box2.focus();
        }
      });
    }
  }

  return { render, refreshGuard, createItem, removeItem, currentKey };
}
