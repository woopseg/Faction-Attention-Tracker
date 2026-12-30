/** Shared helpers: ids, localisation, escaping, dialogs, GM whispers. */
export const ID = "faction-attention-tracker";
export const SOCKET = `module.${ID}`;

export const t = (key, data) => {
  const full = `${ID}.${key}`;
  return data ? game.i18n.format(full, data) : game.i18n.localize(full);
};
export const uid = () => foundry.utils.randomID(16);
export const clone = (v) => foundry.utils.deepClone(v);
export const clamp = (n, a = 0, b = 100) => Math.min(b, Math.max(a, Number(n) || 0));
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const sign = (n, digits = 0) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}`;
export const pct = (n) => `${Number(n).toFixed(1)}%`;
/** A faction value as written for its kind: "37.5%" or "+37.5". */
export const fmt = (f, n) => (f?.kind === "reputation" ? `${n > 0 ? "+" : ""}${Number(n).toFixed(1)}` : pct(n));
export const fmtDelta = (f, n) => `${sign(n, 2)}${f?.kind === "reputation" ? "" : "%"}`;
export const CLASSIFIED = "[Classified, Access Denied]";

/** Tiny synchronous event emitter. Keeps state/checks/ui acyclic. */
export const bus = (() => {
  const map = new Map();
  return {
    on(name, fn) { (map.get(name) ?? map.set(name, new Set()).get(name)).add(fn); },
    emit(name, ...args) { for (const fn of map.get(name) ?? []) { try { fn(...args); } catch (e) { console.error(`${ID} | bus handler for "${name}" failed`, e); } } }
  };
})();

/** Read a DialogV2 form into a plain object (checkboxes become booleans). */
export function readForm(form) {
  const out = {};
  for (const el of form?.elements ?? []) {
    if (!el.name) continue;
    out[el.name] = el.type === "checkbox" ? !!el.checked : el.value;
  }
  return out;
}

/**
 * Modal form dialog on DialogV2. `content` holds fields only (DialogV2 supplies the <form>).
 * Resolves to `{action, data}` for the pressed button, or null when the window is closed.
 */
export async function dialogForm({ title, content, buttons, width = 520, modal = true, onRender = null }) {
  const { DialogV2 } = foundry.applications.api;
  return DialogV2.wait({
    window: { title },
    position: { width },
    modal,
    rejectClose: false,
    content,
    render: onRender ? (event, dialog) => { try { onRender(dialog?.element ?? event?.target?.element ?? event?.target); } catch (e) { console.error(`${ID} | dialog render hook failed`, e); } } : undefined,
    buttons: buttons.map((b) => ({
      action: b.action, label: b.label, default: !!b.default,
      callback: (_event, button) => ({ action: b.action, data: readForm(button?.form) })
    }))
  });
}

export function gmRecipients() { return ChatMessage.getWhisperRecipients("GM").map((u) => u.id); }
export function notifyGM(content, flags = {}) {
  return ChatMessage.create({ content, whisper: gmRecipients(), flags: { [ID]: { system: true, ...flags } } });
}
export function saveFile(data, type, name) {
  const fn = foundry.utils.saveDataToFile ?? globalThis.saveDataToFile;
  return fn(data, type, name);
}
