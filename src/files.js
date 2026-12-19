/**
 * Clipboard API needs a secure context (https/localhost) and a focused page; fall back to the
 * legacy method otherwise, e.g. when testing on a phone over plain http on the LAN.
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    legacyCopy(text);
  }
}

function legacyCopy(text) {
  const textarea = Object.assign(document.createElement("textarea"), { value: text });
  textarea.style.cssText = "position:fixed;opacity:0";
  document.body.append(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("copy failed");
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Briefly swap a button's label, e.g. "Copied!". */
export function flashLabel(button, text, ms = 1200) {
  clearTimeout(button._flashTimer);
  button.dataset.label ??= button.textContent;
  button.textContent = text;
  button._flashTimer = setTimeout(() => {
    button.textContent = button.dataset.label;
  }, ms);
}
