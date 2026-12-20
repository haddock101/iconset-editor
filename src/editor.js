import { cleanSvg, parseSafeSvg } from "./clean-svg.js";
import { fitToGrid } from "./fit-svg.js";
import { copyText, downloadBlob, flashLabel } from "./files.js";
import { createNodeProps } from "./node-props.js";
import { roundSvg } from "./round-svg.js";
import { askText, plainInput } from "./ask.js";
import { createUndo } from "./undo.js";
import { NAME } from "./store.js";
import { checkSvg, fixAll, summarize } from "./check-svg.js";
import { createCompare } from "./compare.js";
import { formatTags, parseTags, sameTags, tagsProblem } from "./tags.js";

const PREVIEW_SIZES = [16, 24, 32, 48];
const NEW_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="8"/>
</svg>`;

/**
 * Overlay editor: SVG markup on one side, live preview on a 24×24 grid on the other.
 * Save, Duplicate, Delete and History go through the store (store.js): the icon database
 * for signed-in editors, or src/icons files under `npm run dev`.
 */
export function createEditor(dialog, { store }) {
  const exists = (name) => store.has(name);
  const $ = (selector) => dialog.querySelector(selector);
  const nameEl = $(".editor-name");
  const code = $(".editor-code");
  const canvas = $(".editor-render");
  const undo = createUndo(code, { onRestore: () => render() });
  const props = createNodeProps({
    code: $(".editor-code"),
    render: canvas,
    overlay: $(".editor-handles"),
    panel: $(".node-props"),
    undo,
  });
  plainInput(code);
  const tagsInput = plainInput($(".editor-tags-input"));
  tagsInput.addEventListener("input", () => updateStatus());
  tagsInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      save();
    }
  });
  const sizes = $(".editor-sizes");
  const error = $(".editor-error");
  const status = $(".editor-status");
  const saveButton = $('[data-action="save"]');
  const duplicateButton = $('[data-action="duplicate"]');
  const deleteButton = $('[data-action="remove"]');
  const renameButton = $('[data-action="rename"]');
  const historyButton = $('[data-action="history"]');
  const history = $(".history");
  const historyList = $(".history-list");
  const nodePanel = $(".node-props");
  const compare = createCompare({ layer: $(".editor-compare"), root: $(".compare"), store, getSaved: () => saved });
  const checkList = $(".check-list");
  const checkSummary = $(".check-summary");
  const fixAllButton = $('[data-action="fixAll"]');
  let checked = null; // markup the check list shows
  let issues = []; // ... and its findings
  const roundDecimals = $(".round-decimals");
  roundDecimals.value = localStorage.getItem("iconset-editor.round") ?? "1";
  roundDecimals.addEventListener("change", () => localStorage.setItem("iconset-editor.round", roundDecimals.value));
  $(".editor-grid").innerHTML = gridSvg();

  let name = "";
  let saved = ""; // markup as last saved
  let savedTags = []; // tags as last saved
  let isNew = false; // not saved anywhere yet
  let can = store.can();

  const tagsChanged = () => !sameTags(parseTags(tagsInput.value), savedTags);
  const isDirty = () => code.value !== saved || tagsChanged();
  const isValid = () => !error.textContent;

  function render() {
    const result = parseSafeSvg(code.value);
    error.textContent = result.error ?? "";
    if (result.svg) {
      const svg = document.importNode(result.svg, true);
      canvas.replaceChildren(svg);
      sizes.replaceChildren(
        ...PREVIEW_SIZES.map((size) => {
          const figure = document.createElement("figure");
          const small = svg.cloneNode(true);
          small.setAttribute("width", size);
          small.setAttribute("height", size);
          figure.append(small, Object.assign(document.createElement("figcaption"), { textContent: size }));
          return figure;
        }),
      );
    }
    dialog.classList.toggle("has-error", !isValid());
    updateStatus();
    props.update();
    compare.refresh();
    updateCheck();
  }

  /** The checker's findings for the markup; each selects the place it's about. */
  function updateCheck() {
    if (checked === code.value) return;
    checked = code.value;
    issues = checkSvg(code.value);
    const fixable = issues.filter((i) => i.fix?.auto).length;
    fixAllButton.hidden = !fixable;
    fixAllButton.textContent = `Fix all (${fixable})`;
    const { error: errors, warning: warnings } = summarize(issues);
    checkSummary.textContent = issues.length
      ? [errors && `${errors} error${errors === 1 ? "" : "s"}`, warnings && `${warnings} warning${warnings === 1 ? "" : "s"}`]
          .filter(Boolean)
          .join(", ")
      : "";
    checkSummary.dataset.level = errors ? "error" : warnings ? "warning" : "";
    if (!issues.length) {
      checkList.replaceChildren(Object.assign(document.createElement("li"), { className: "check-ok", textContent: "No problems found." }));
      return;
    }
    checkList.replaceChildren(
      ...issues.map(({ level, message, start, end, fix }, index) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "check-item";
        button.dataset.level = level;
        button.dataset.start = start;
        button.dataset.end = end;
        const line = code.value.slice(0, start).split("\n").length;
        button.append(
          Object.assign(document.createElement("span"), { className: "check-line", textContent: `L${line}` }),
          Object.assign(document.createElement("span"), { textContent: message }),
        );
        button.title = `${level === "error" ? "Error" : "Warning"}: select it in the markup`;
        item.append(button);
        if (fix) {
          const fixButton = Object.assign(document.createElement("button"), { type: "button", className: "button check-fix", textContent: fix.label, title: fix.title });
          fixButton.dataset.fix = index;
          item.append(fixButton);
        }
        return item;
      }),
    );
  }

  /** Run a checker fix on `text`: its own edit, or the Clean up / Fit the editor does. */
  function runFix(fix, text) {
    if (fix.apply) return fix.apply(text);
    if (fix.action === "cleanUp") return cleanSvg(text).svg ?? text;
    if (fix.action === "fit") return fitToGrid(text)?.svg ?? text;
    return text;
  }

  checkList.addEventListener("click", (event) => {
    const fixButton = event.target.closest(".check-fix");
    if (fixButton) {
      const issue = checked === code.value ? issues[Number(fixButton.dataset.fix)] : null;
      if (!issue) return updateCheck();
      const text = runFix(issue.fix, code.value);
      if (text === code.value) return updateStatus(`${issue.fix.label}: nothing to change.`);
      replaceCode(text, Math.min(issue.start + 1, text.length));
      updateStatus(`${issue.fix.title}: done. ⌘Z undoes it.`);
      return;
    }
    const button = event.target.closest(".check-item");
    if (!button) return;
    const start = Number(button.dataset.start);
    code.focus();
    code.setSelectionRange(start, Number(button.dataset.end));
    scrollToOffset(code, start);
    props.update();
  });

  function updateStatus(message) {
    status.textContent = message ?? (isNew ? "New icon, not saved yet" : isDirty() ? "Unsaved changes" : can.reason ?? "");
    for (const button of dialog.querySelectorAll('[data-action="copy"], [data-action="download"]')) {
      button.disabled = !isValid();
    }
    saveButton.disabled = !isValid() || !(isDirty() || isNew);
    duplicateButton.disabled = !isValid();
    $('[data-action="cleanUp"]').disabled = !isValid();
    $('[data-action="round"]').disabled = !isValid();
    $('[data-action="revert"]').disabled = !isDirty();
    $('[data-action="undo"]').disabled = !undo.canUndo();
    $('[data-action="redo"]').disabled = !undo.canRedo();
  }

  /** Show or hide what this visitor may use; called on open and when they sign in or out. */
  function applyPermissions() {
    const before = JSON.stringify(can);
    can = store.can();
    saveButton.hidden = !can.edit;
    tagsInput.readOnly = !can.edit;
    duplicateButton.hidden = !can.edit;
    deleteButton.hidden = !can.delete || isNew;
    renameButton.hidden = !can.edit || isNew;
    historyButton.hidden = !can.history || (isNew && !store.wasDeleted(name));
    if (historyButton.hidden) showHistory(false);
    if (dialog.open && JSON.stringify(can) !== before) updateStatus();
  }

  function savedMessage(icon) {
    return store.mode === "files" ? `Saved to src/icons/${name}.svg` : `Saved as revision ${icon.revision}`;
  }

  /** Save the markup and/or the tags, whichever changed (a new icon: both). */
  async function save(base) {
    if (!can.edit || saveButton.disabled) return;
    const svg = code.value;
    const tags = parseTags(tagsInput.value);
    const problem = tagsProblem(tags);
    if (problem) return updateStatus(problem);
    saveButton.disabled = true;
    try {
      const messages = [];
      if (isNew) {
        messages.push(savedMessage(await store.create(name, svg, tags)));
      } else {
        if (svg !== saved) messages.push(savedMessage(await store.save(name, svg, base)));
        saved = svg;
        if (!sameTags(tags, savedTags)) {
          await store.setTags(name, tags);
          messages.push(store.mode === "files" ? "Tags saved to src/tags.json" : "Tags saved");
        }
      }
      saved = svg;
      savedTags = tags;
      tagsInput.value = formatTags(tags);
      isNew = false;
      applyPermissions();
      updateStatus(messages.join(". "));
      if (!history.hidden) loadHistory();
    } catch (err) {
      if (err.status === 409 && err.data?.current) return resolveConflict(err.data.current);
      updateStatus(`Save failed: ${err.message}`);
    }
  }

  /** Someone saved this icon after it was opened here. */
  function resolveConflict(current) {
    const when = formatDate(current.updated_at);
    const replace = confirm(
      `“${name}” was saved by someone else after you opened it (revision ${current.revision}, ${when}).\n\n` +
        "OK replaces it with your version (theirs stays in History). Cancel keeps your edits here without saving.",
    );
    saveButton.disabled = false;
    if (replace) return save(current.revision);
    updateStatus(`Not saved: “${name}” changed meanwhile. Open History to compare, or Save again to replace it.`);
  }

  /** Rename the saved icon; unsaved edits stay in the editor, under the new name. */
  async function rename() {
    const input = await askText({ title: `Rename “${name}”`, message: "Letters, digits and hyphens.", value: name, submit: "Rename" });
    if (input === null) return;
    const newName = toIconName(input);
    if (newName === name) return;
    if (!NAME.test(newName)) return updateStatus("Use letters, digits and hyphens for the name.");
    if (exists(newName)) return updateStatus(`An icon named “${newName}” already exists.`);
    const oldName = name;
    try {
      await store.rename(oldName, newName);
    } catch (err) {
      return updateStatus(`Rename failed: ${err.message}`);
    }
    name = newName;
    nameEl.textContent = name;
    updateStatus(
      store.mode === "files"
        ? `Renamed src/icons/${oldName}.svg to ${name}.svg`
        : `Renamed from “${oldName}”; the history came along.`,
    );
    if (!history.hidden) loadHistory();
  }

  async function remove() {
    if (!confirm(`Delete “${name}”?\n\nIts history is kept: a new icon with the same name can bring back any revision.`)) return;
    try {
      await store.remove(name);
      dialog.close();
    } catch (err) {
      updateStatus(`Delete failed: ${err.message}`);
    }
  }

  function showHistory(show) {
    history.hidden = !show;
    nodePanel.hidden = show;
    historyButton.setAttribute("aria-pressed", String(show));
    if (show) loadHistory();
  }

  async function loadHistory() {
    historyList.replaceChildren(Object.assign(document.createElement("li"), { textContent: "Loading…" }));
    let revisions;
    try {
      revisions = await store.revisions(name);
    } catch (err) {
      historyList.firstChild.textContent = `Couldn't load the history: ${err.message}`;
      return;
    }
    const current = store.get(name)?.revision;
    historyList.replaceChildren(
      ...(revisions.length ? revisions : [null]).map((revision) => {
        const item = document.createElement("li");
        if (!revision) {
          item.textContent = "No saved revisions yet.";
          return item;
        }
        const button = Object.assign(document.createElement("button"), { type: "button", className: "history-item" });
        button.disabled = revision.deleted;
        button.dataset.revision = revision.id;
        const label = revision.deleted ? "Deleted" : revision.id === current ? "Current" : "";
        button.innerHTML = `
          <span class="history-thumb" aria-hidden="true"></span>
          <span class="history-id">#${revision.id}</span>
          <span class="history-when"></span>
          <span class="history-tag"></span>
          <span class="history-who"></span>`;
        button.querySelector(".history-when").textContent = formatDate(revision.created_at);
        const thumb = revision.svg && parseSafeSvg(revision.svg).svg;
        if (thumb) button.querySelector(".history-thumb").append(document.importNode(thumb, true));
        button.querySelector(".history-tag").textContent = label;
        button.querySelector(".history-who").textContent = [revision.author ?? "removed account", revision.note]
          .filter(Boolean)
          .join(" · ");
        button.addEventListener("click", () => {
          replaceCode(revision.svg, 0);
          for (const other of historyList.querySelectorAll(".history-item")) {
            other.classList.toggle("is-loaded", other === button);
          }
          updateStatus(
            revision.id === current ? "This is the current revision." : `Loaded revision ${revision.id}. Save to make it current.`,
          );
        });
        item.append(button);
        if (revision.svg) {
          const compareButton = Object.assign(document.createElement("button"), {
            type: "button",
            className: "button history-compare",
            textContent: "Compare",
            title: `Show revision ${revision.id} faintly behind the icon`,
          });
          compareButton.addEventListener("click", () => compare.set({ kind: "revision", id: revision.id, svg: revision.svg }));
          item.append(compareButton);
        }
        return item;
      }),
    );
  }

  /** Save what's in the editor as a new icon, then keep editing the new one. */
  async function duplicate() {
    if (!can.edit || duplicateButton.disabled) return;
    const problem = tagsProblem(parseTags(tagsInput.value));
    if (problem) return updateStatus(problem);
    const note = isDirty() ? `\n\nYour unsaved edits go into the copy; “${name}” itself stays unchanged.` : "";
    const input = await askText({
      title: `Duplicate “${name}”`,
      message: `Name for the copy.${note}`,
      value: uniqueName(copyName(name)),
      submit: "Duplicate",
    });
    if (input === null) return;

    const newName = toIconName(input);
    if (!NAME.test(newName)) return updateStatus("Use letters, digits and hyphens for the name.");
    if (exists(newName)) return updateStatus(`An icon named “${newName}” already exists.`);
    let icon;
    try {
      icon = await store.create(newName, code.value, parseTags(tagsInput.value));
    } catch (err) {
      return updateStatus(`Duplicate failed: ${err.message}`);
    }
    name = newName;
    saved = code.value;
    savedTags = parseTags(tagsInput.value);
    nameEl.textContent = name;
    showHistory(false);
    applyPermissions();
    updateStatus(store.mode === "files" ? `Created src/icons/${name}.svg` : `Created “${name}” (revision ${icon.revision})`);
  }

  /** "bell" → "bell-copy", or "bell-copy-2" etc. if taken. */
  function uniqueName(base) {
    if (!exists(base)) return base;
    let n = 2;
    while (exists(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  }

  function close() {
    if (isDirty() && !isNew && !confirm(`Discard unsaved changes to “${name}”?`)) return;
    dialog.close();
  }

  const actions = {
    close,
    save: () => save(),
    duplicate,
    remove,
    rename,
    history: () => showHistory(history.hidden),
    undo: () => undo.undo(),
    redo: () => undo.redo(),
    revert() {
      replaceCode(saved);
      tagsInput.value = formatTags(savedTags);
      updateStatus();
    },
    round() {
      const decimals = Number(roundDecimals.value);
      const step = roundDecimals.selectedOptions[0].textContent;
      const result = roundSvg(code.value, decimals, code.selectionStart);
      if (!result.changed) return updateStatus(`Every coordinate is already a multiple of ${step}.`);
      replaceCode(result.text, result.caret);
      updateStatus(`Rounded ${result.changed} number${result.changed === 1 ? "" : "s"} to multiples of ${step}. ⌘Z undoes it.`);
    },
    fixAll() {
      const { text, fixed } = fixAll(code.value, runFix);
      if (!fixed) return updateStatus("Nothing Fix all can change.");
      replaceCode(text);
      updateStatus(`Fixed ${fixed} finding${fixed === 1 ? "" : "s"}. ⌘Z undoes it.`);
    },
    cleanUp() {
      const result = cleanSvg(code.value);
      if (result.error) return;
      if (result.svg === code.value.trim()) return updateStatus(["Already clean.", ...result.notes].join(" "));
      replaceCode(result.svg);
      updateStatus(["Cleaned up; review it, then Save.", ...result.notes].join(" "));
    },
    async copy(button) {
      await copyText(code.value);
      flashLabel(button, "Copied!");
    },
    download() {
      downloadBlob(new Blob([`${code.value.trim()}\n`], { type: "image/svg+xml" }), `${name}.svg`);
    },
  };

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) return close(); // click on the backdrop
    const button = event.target.closest("[data-action]");
    if (button) actions[button.dataset.action](button);
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault(); // Esc: go through the unsaved-changes check
    close();
  });
  // On the whole page, not just the dialog: after a drag, focus can be on the page itself
  // (the property field it was in got rebuilt).
  document.addEventListener("keydown", (event) => {
    if (!dialog.open || document.querySelector(".ask-dialog[open]")) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === "s") {
      event.preventDefault();
      save();
    } else if (mod && key === "z") {
      // ⌘Z / ⇧⌘Z (Ctrl on Windows and Linux), also from the property fields
      event.preventDefault();
      if (event.shiftKey) undo.redo();
      else undo.undo();
    } else if (event.ctrlKey && key === "y") {
      event.preventDefault();
      undo.redo();
    }
  });
  code.addEventListener("input", render);

  // A whole SVG pasted from elsewhere (another icon set, a drawing app) is scaled to fill 24×24.
  code.addEventListener("paste", (event) => {
    const pasted = event.clipboardData?.getData("text/plain") ?? "";
    if (!/<svg[\s>]/i.test(pasted)) return;
    const fitted = fitToGrid(pasted);
    if (!fitted) return;
    event.preventDefault();
    undo.beforeChange();
    code.setRangeText(fitted.svg, code.selectionStart, code.selectionEnd, "end");
    undo.record();
    render();
    updateStatus(`Resized from viewBox “${fitted.from}” to 24×24. Clean up matches it to the set's style.`);
  });

  /** Replace the whole markup as one undo step (Revert, Clean up, Round, a loaded revision). */
  function replaceCode(text, caret = Math.min(code.selectionStart, text.length)) {
    undo.beforeChange();
    code.value = text;
    code.setSelectionRange(caret, caret);
    undo.record();
    render();
  }

  function show(iconName, svg, asNew, tags = []) {
    name = iconName;
    saved = svg;
    savedTags = tags;
    tagsInput.value = formatTags(tags);
    isNew = asNew;
    nameEl.textContent = name;
    code.value = saved;
    code.setSelectionRange(0, 0);
    undo.reset();
    compare.reset();
    showHistory(false);
    applyPermissions();
    render();
    dialog.showModal();
    props.update(); // positions handles now that the dialog is laid out
    code.scrollTop = 0;
    // On touch screens, focusing would pop up the keyboard over the preview; tap to type instead.
    if (matchMedia("(pointer: coarse)").matches) {
      document.activeElement?.blur();
      return;
    }
    code.focus();
    code.setSelectionRange(0, 0);
  }

  return {
    open(icon) {
      show(icon.name, icon.svg, false, icon.tags ?? []);
    },

    /** Ask for a name, then open a starter icon that Save creates. */
    async create() {
      const input = await askText({ title: "New icon", message: "Name for the new icon: letters, digits and hyphens.", submit: "Create" });
      if (input === null) return;
      const newName = toIconName(input);
      if (!NAME.test(newName)) return alert("Use letters, digits and hyphens for the name.");
      if (exists(newName)) return alert(`An icon named “${newName}” already exists.`);
      show(newName, NEW_ICON, true);
      if (store.wasDeleted(newName)) updateStatus(`“${newName}” was deleted before: its old revisions are in History.`);
    },

    applyPermissions,
  };
}

function formatDate(iso) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
}

/** "bell" and "bell-copy-3" both become "bell-copy", so copies of copies don't pile up suffixes. */
function copyName(name) {
  return `${name.replace(/-copy(-\d+)?$/, "")}-copy`;
}

/** Turn free text into a file-safe icon name: "Copy of Bell" → "copy-of-bell". */
function toIconName(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/\.svg$/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** 24×24 unit grid plus Feather's 2px keyline, drawn behind the preview. */
function gridSvg() {
  const lines = Array.from({ length: 23 }, (_, i) => `M${i + 1} 0V24M0 ${i + 1}H24`).join("");
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path class="grid-lines" d="${lines}" vector-effect="non-scaling-stroke"/>
      <path class="grid-center" d="M12 0V24M0 12H24" vector-effect="non-scaling-stroke"/>
      <rect class="grid-keyline" x="2" y="2" width="20" height="20" rx="0.5" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

/** Scroll a (wrapping) textarea so the text at `offset` is in view, a third of the way down. */
function scrollToOffset(textarea, offset) {
  const style = getComputedStyle(textarea);
  const mirror = document.createElement("div");
  for (const name of ["font", "lineHeight", "padding", "letterSpacing", "tabSize"]) mirror.style[name] = style[name];
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    boxSizing: "border-box",
    width: `${textarea.clientWidth}px`,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
  });
  mirror.textContent = textarea.value.slice(0, offset);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.append(marker);
  document.body.append(mirror);
  const top = marker.offsetTop;
  mirror.remove();
  textarea.scrollTop = Math.max(0, top - textarea.clientHeight / 3);
}
