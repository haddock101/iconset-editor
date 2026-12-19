/**
 * Undo and redo for the editor's markup. The browser's own undo only knows about typing (a change
 * made by script, like a property edit, a dragged handle or Clean up, breaks it), so the editor
 * keeps its own history of every change, typing included, and handles ⌘Z / ⇧⌘Z itself.
 *
 * Changes with the same `group` that follow each other closely make one step: a whole drag,
 * a burst of typing, a run of ↑/↓ in a field.
 */
const MERGE_MS = 1000;
const MAX_STEPS = 300;

export function createUndo(code, { onRestore }) {
  let steps; // [{ value, start, end }]: each state of the markup, with the selection in it
  let index; // the state shown now
  let lastGroup = null;
  let lastTime = 0;

  const snapshot = () => ({ value: code.value, start: code.selectionStart, end: code.selectionEnd });

  const undo = {
    /** Start over with what's in the markup now (an icon was opened). */
    reset() {
      steps = [snapshot()];
      index = 0;
      lastGroup = null;
    },

    /** Note where the selection is just before a change, so undoing that change puts it back. */
    beforeChange() {
      // A change that wasn't recorded (made by script elsewhere) becomes a step of its own first,
      // so undoing what comes next goes back to it, not past it.
      if (steps[index].value !== code.value) undo.record();
      steps[index].start = code.selectionStart;
      steps[index].end = code.selectionEnd;
    },

    /**
     * The markup has changed (by typing or by script): add a step, or extend the last one if it
     * has the same group and came within a second (or at any time, with `hold`, e.g. a drag).
     */
    record(group = null, { hold = false } = {}) {
      const state = snapshot();
      if (state.value === steps[index].value) return;
      const now = Date.now();
      const merge = group && group === lastGroup && (hold || now - lastTime < MERGE_MS) && index > 0;
      steps.length = index + 1; // a new change drops what could be redone
      if (merge) steps[index] = state;
      else {
        steps.push(state);
        index++;
        if (steps.length > MAX_STEPS) {
          steps.shift();
          index--;
        }
      }
      lastGroup = group;
      lastTime = now;
    },

    undo: () => go(-1),
    redo: () => go(1),
    canUndo: () => index > 0,
    canRedo: () => index < steps.length - 1,
  };

  function go(delta) {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return false;
    // Undoing returns to the previous state with the selection it had just before the change.
    index = target;
    const { value, start, end } = steps[index];
    code.value = value;
    code.setSelectionRange(start, end);
    lastGroup = null;
    onRestore();
    return true;
  }

  // Typing: one step per burst of the same kind (inserting, deleting), and a new step after a pause.
  code.addEventListener("beforeinput", (event) => {
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault(); // Edit menu or a shake on iOS: use this history instead
      go(event.inputType === "historyUndo" ? -1 : 1);
      return;
    }
    if (lastGroup !== typingGroup(event.inputType)) undo.beforeChange();
  });
  code.addEventListener("input", (event) => {
    if (event.isTrusted) undo.record(typingGroup(event.inputType));
  });

  undo.reset();
  return undo;
}

function typingGroup(inputType = "") {
  if (inputType.startsWith("insertFromPaste") || inputType.startsWith("insertFromDrop")) return null; // a step of its own
  return inputType.startsWith("delete") ? "typing:delete" : "typing:insert";
}
