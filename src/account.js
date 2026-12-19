import { session } from "./api.js";

/** The account dialog's modes: what it asks for and what submitting does. */
const MODES = {
  signIn: {
    title: "Sign in",
    intro: "",
    fields: ["email", "password"],
    submit: "Sign in",
    run: ({ email, password }) => session.signIn(email, password),
  },
  register: {
    title: "Create account",
    intro: "Accounts are for editors: the email must be on the site's list of editors.",
    fields: ["email", "password"],
    submit: "Create account",
    run: ({ email, password }) => session.register(email, password),
  },
  forgot: {
    title: "Reset password",
    intro: "We'll email you a link to choose a new password.",
    fields: ["email"],
    submit: "Send link",
    run: ({ email }) => session.forgotPassword(email),
    done: "If that email has an account, a link is on its way. It works for an hour.",
  },
  reset: {
    title: "Choose a new password",
    intro: "At least 8 characters. Every other sign-in of this account is signed out.",
    fields: ["password"],
    submit: "Set password",
    run: ({ password }, token) => session.resetPassword(token, password),
  },
};

/**
 * Sign in / out in the page header, plus the dialog for signing in, creating an editor
 * account and resetting a forgotten password (the emailed link opens this page with
 * #reset=<token>).
 */
export function bindAccount({ bar, dialog }) {
  const button = bar.querySelector("#account-button");
  const email = bar.querySelector(".account-email");
  const form = dialog.querySelector("form");
  const message = dialog.querySelector(".account-message");
  const submit = form.querySelector('[type="submit"]');
  let mode = "signIn";
  let resetToken = null;

  bar.hidden = false;

  function show(newMode) {
    mode = newMode;
    const config = MODES[mode];
    dialog.querySelector("h2").textContent = config.title;
    dialog.querySelector(".account-intro").textContent = config.intro;
    for (const field of form.querySelectorAll("[data-field]")) {
      field.hidden = !config.fields.includes(field.dataset.field);
      field.querySelector("input").disabled = field.hidden;
    }
    form.elements.password.autocomplete = mode === "signIn" ? "current-password" : "new-password";
    submit.textContent = config.submit;
    submit.hidden = false;
    form.querySelector('[data-mode="forgot"]').hidden = mode !== "signIn";
    form.querySelector(".account-switch").hidden = mode !== "signIn";
    setMessage("");
    if (!dialog.open) dialog.showModal();
    form.querySelector("input:not(:disabled)").focus();
  }

  function setMessage(text, info = false) {
    message.textContent = text;
    message.classList.toggle("is-info", info);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = form.querySelector("input:invalid:not(:disabled)");
    if (input) {
      setMessage(input.name === "email" ? "Enter a valid email address." : "The password needs at least 8 characters.");
      return input.focus();
    }
    const values = { email: form.elements.email.value.trim(), password: form.elements.password.value };
    submit.disabled = true;
    try {
      await MODES[mode].run(values, resetToken);
      if (MODES[mode].done) {
        setMessage(MODES[mode].done, true);
        submit.hidden = true;
        return;
      }
      resetToken = null;
      form.reset();
      dialog.close();
    } catch (err) {
      setMessage(err.message);
    } finally {
      submit.disabled = false;
    }
  });

  form.addEventListener("click", (event) => {
    const target = event.target.closest("[data-mode], [data-action]");
    if (target?.dataset.mode) show(target.dataset.mode);
    if (target?.dataset.action === "cancel") dialog.close();
  });

  dialog.addEventListener("close", () => {
    form.elements.password.value = "";
    resetToken = null;
  });

  button.addEventListener("click", () => (session.user ? session.signOut() : show("signIn")));

  session.onChange((user) => {
    email.textContent = user?.email ?? "";
    button.textContent = user ? "Sign out" : "Sign in";
  });

  // Arrived from a password reset email: take the token out of the address bar right away.
  function checkResetLink() {
    const reset = location.hash.match(/^#reset=([0-9a-f]{64})$/i);
    if (!reset) return;
    history.replaceState(null, "", location.pathname + location.search);
    show("reset");
    resetToken = reset[1];
  }
  checkResetLink();
  window.addEventListener("hashchange", checkResetLink);
}
