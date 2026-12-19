/**
 * Turn off everything that would change what's typed: auto-capitalization, autocorrect, spell
 * checking and autofill. For fields that take code, names, numbers or search terms (where the
 * user decides about capitals), unlike prose.
 */
export function plainInput(input) {
  input.autocapitalize = "off";
  input.setAttribute("autocorrect", "off"); // Safari only, no property for it
  input.spellcheck = false;
  input.autocomplete = "off";
  return input;
}

let dialog;

/**
 * Ask for a line of text, like prompt(), but with a plain field: prompt()'s own field can't
 * turn off auto-capitalization, so iOS would capitalize a file name's first letter.
 * Resolves to the text, or null when cancelled.
 */
export function askText({ title, message = "", value = "", submit = "OK" }) {
  dialog ??= createDialog();
  const form = dialog.querySelector("form");
  const input = form.elements.text;
  dialog.querySelector("h2").textContent = title;
  dialog.querySelector(".ask-message").textContent = message;
  form.querySelector('[value="ok"]').textContent = submit;
  input.value = value;
  dialog.returnValue = "";
  dialog.showModal();
  input.focus();
  input.select();

  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok" ? input.value : null), { once: true });
  });
}

function createDialog() {
  const element = document.createElement("dialog");
  element.className = "account-dialog ask-dialog";
  element.setAttribute("aria-labelledby", "ask-title");
  element.innerHTML = `
    <form class="account-form" method="dialog">
      <h2 id="ask-title"></h2>
      <p class="account-intro ask-message"></p>
      <input name="text" type="text" class="ask-input" aria-labelledby="ask-title" />
      <div class="account-actions">
        <span class="spacer"></span>
        <button type="submit" class="button" value="cancel" formnovalidate>Cancel</button>
        <button type="submit" class="button button--primary" value="ok"></button>
      </div>
    </form>`;
  plainInput(element.querySelector("input"));
  // Enter in the field submits without a button, which would leave returnValue empty
  element.querySelector("input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      element.close("ok");
    }
  });
  document.body.append(element);
  return element;
}
