/** Tracker window (ApplicationV2), faction dialogs, settings, import/export. No jQuery, no V1. */
import { isReputation, minValue, clampValue, diceValue, strength, influenceTens, collisionDelta, noAttemptPenalty, parseRanges, checkFailureTable, validateImport, uniqueSlug, makeSlug, ValidationError, DIE_RE } from "./rules.mjs";
import { ID, t, uid, clone, clamp, esc, sign, fmt, fmtDelta, CLASSIFIED, bus, dialogForm, notifyGM, saveFile } from "./util.mjs";
import { store, meta, commit, ABORT, canWrite, getFaction, options, scaleOf, defaultScale, currentModifier, makeFaction, sanitizeStore, takenSlugs, broadcastPublic, loadStore, repNames, defaultRepNames } from "./state.mjs";
import { startGroupCheck, openReview } from "./checks.mjs";
import { logChange, ensureLog } from "./log.mjs";
import { systemSkillChoices, skillLabel, entryFromItem, canonicalEntry, hasNativeTest, compendiumSkillChoices } from "./adapters.mjs";

const needWriter = () => { if (canWrite()) return true; ui.notifications.warn(t("ReadOnlyNotice")); return false; };
const fail = (e) => { console.error(`${ID} |`, e); ui.notifications.error(e instanceof ValidationError ? e.message : `${t("ActionFailed")}: ${e.message}`); };
const buttons = (ok, extra = []) => [{ action: "ok", label: ok, default: true }, ...extra, { action: "cancel", label: t("Cancel") }];

/* ---------- main window ---------- */

let app = null;

/** Per-client window preferences (size/position per mode, compact flag). localStorage: players cannot write settings. */
const prefsKey = () => `${ID}.window.${game.user.id}`;
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(prefsKey())) ?? {}; } catch { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(prefsKey(), JSON.stringify(p)); } catch { /* storage unavailable: window just forgets its size */ } };
const MINI_DEFAULT = { width: 300, height: "auto" };
const FULL_DEFAULT = { width: 720, height: 460 };

function makeAppClass() {
  const { ApplicationV2 } = foundry.applications.api;
  return class FactionAttentionApp extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: `${ID}-app`, classes: ["faction-attention"], tag: "div",
      window: { title: `${ID}.ModuleTitle`, icon: "fa-solid fa-eye", resizable: true }, position: { ...FULL_DEFAULT }
    };
    root = null;
    saveTimer = null;

    constructor(options = {}) {
      const p = loadPrefs();
      super({ ...options, position: { ...(p.compact ? MINI_DEFAULT : FULL_DEFAULT), ...((p.compact ? p.mini : p.full) ?? {}) } });
    }

    get compact() { return !!loadPrefs().compact; }

    setPosition(position) {
      const result = super.setPosition?.(position);
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.rememberPosition(), 300);
      return result;
    }

    rememberPosition() {
      const pos = this.position;
      if (!pos) return;
      const p = loadPrefs();
      const keep = {};
      for (const k of ["left", "top", "width", "height"]) if (Number.isFinite(pos[k])) keep[k] = pos[k];
      p[p.compact ? "mini" : "full"] = keep;
      savePrefs(p);
    }

    async toggleCompact() {
      this.rememberPosition();
      const p = loadPrefs();
      p.compact = !p.compact;
      savePrefs(p);
      this.setPosition({ ...(p.compact ? MINI_DEFAULT : FULL_DEFAULT), ...((p.compact ? p.mini : p.full) ?? {}) });
      await this.render();
    }

    async _renderHTML() {
      if (!this.root) {
        this.root = document.createElement("section");
        this.root.addEventListener("click", (ev) => { const el = ev.target.closest("[data-action]"); if (el) onAction(el.dataset.action, el.dataset.id, this); });
      }
      this.root.className = `fat-shell${this.compact ? " fat-compact" : ""}`;
      const scrolled = this.root.querySelector(".fat-bars")?.scrollTop ?? 0;
      this.root.innerHTML = shellHtml(this.compact);
      requestAnimationFrame(() => { const list = this.root?.querySelector(".fat-bars"); if (list) list.scrollTop = scrolled; });
      return this.root;
    }
    _replaceHTML(result, content) { if (result.parentNode !== content) content.replaceChildren(result); }
    async _onClose() { clearTimeout(this.saveTimer); this.rememberPosition(); this.root = null; app = null; }
  };
}

function shellHtml(compact) {
  const vm = viewModelSafe();
  const gm = game.user.isGM;
  const edit = gm && canWrite();
  const toggle = `<button type="button" class="fat-toggle" data-action="compact" title="${esc(t(compact ? "Expand" : "Collapse"))}" aria-label="${esc(t(compact ? "Expand" : "Collapse"))}"><i class="fa-solid ${compact ? "fa-up-right-and-down-left-from-center" : "fa-down-left-and-up-right-to-center"}"></i></button>`;
  let banner = "";
  if (meta.mode === "error") banner = `<div class="fat-banner fat-banner-error" role="alert"><b>${esc(t("StoreUnreadable"))}</b> ${esc(meta.error ?? "")}<div><button type="button" data-action="export-raw">${esc(t("ExportRaw"))}</button><button type="button" data-action="retry">${esc(t("Retry"))}</button></div></div>`;
  else if (gm && meta.mode === "reader") banner = `<div class="fat-banner" role="status">${esc(t("ReadOnlyNotice"))}</div>`;
  if (!vm.available) return `<header class="fat-head">${toggle}</header>${banner}<p>${esc(t("NotShared"))}</p>`;
  if (vm.classified && !gm) return `<header class="fat-head">${toggle}</header><p class="fat-classified" role="status">${esc(CLASSIFIED)}</p>`;
  const rowOf = (f) => {
    const v = Number.isFinite(f.value) ? f.value : null;
    const rep = f.kind === "reputation";
    const fill = !rep ? `left:0;width:${clamp(v ?? 0)}%` : `left:${50 + Math.min(0, v ?? 0) / 2}%;width:${Math.abs(v ?? 0) / 2}%`;
    const notes = [];
    if (!compact && (gm || rep) && f.band) notes.push(f.band);
    if (!compact && rep && v !== null) { const tens = influenceTens(v, options().repRounding); notes.push(`Influence ${tens > 0 ? "+" : ""}${tens}`); }
    return `<div class="fat-row"><button type="button" class="fat-faction" ${edit ? `data-action="open" data-id="${esc(f.id)}"` : "disabled"}><span class="fat-dot" style="background:${esc(f.color)}"></span>${esc(f.name)}</button>
      <div class="fat-track${rep ? " fat-track-rep" : ""}" role="progressbar" aria-valuemin="${rep ? -100 : 0}" aria-valuemax="100" ${v === null ? "" : `aria-valuenow="${Math.round(v)}"`} aria-label="${esc(f.name)}"><div class="fat-fill" style="${fill};background:${esc(f.color)}"></div></div>
      <span class="fat-value">${v === null ? "" : esc(fmt(f, v))}${notes.length ? `<small>${esc(notes.join(" · "))}</small>` : ""}</span>
      ${edit && !compact ? `<button type="button" data-action="edit" data-id="${esc(f.id)}" title="${esc(t("Edit"))}" aria-label="${esc(t("Edit"))}"><i class="fa-solid fa-gear"></i></button>` : "<span></span>"}</div>`;
  };
  const groups = ["attention", "reputation"].map((kind) => [kind, vm.factions.filter((f) => (f.kind ?? "attention") === kind)]).filter(([, list]) => list.length);
  const rows = groups.map(([kind, list]) => `${groups.length > 1 || kind === "reputation" ? `<h3 class="fat-group">${esc(t(`Kind_scale_${kind}`))}</h3>` : ""}${list.map(rowOf).join("")}`).join("");
  const nav = edit && !compact ? `<nav><button type="button" data-action="add"><i class="fa-solid fa-plus"></i> ${esc(t("AddFaction"))}</button><button type="button" data-action="settings"><i class="fa-solid fa-sliders"></i> ${esc(t("Settings"))}</button></nav>` : "";
  const footer = !compact && gm ? `<footer>${meta.mode !== "error" ? `<button type="button" data-action="export">${esc(t("Export"))}</button>${edit ? `<button type="button" data-action="import">${esc(t("Import"))}</button>` : ""}` : ""}${store.activeCheck ? `<button type="button" data-action="resume-check">${esc(t("ResumeCheck"))}</button>` : ""}</footer>` : "";
  return `<header class="fat-head">${gm && !compact ? `<span class="fat-mode">${esc(t("GMMode"))}</span>` : "<span></span>"}${nav}${toggle}</header>
    ${banner}<div class="fat-bars">${rows || `<p>${esc(t("NoFactions"))}</p>`}</div>${footer}`;
}

import { viewModel } from "./state.mjs";
const viewModelSafe = () => { try { return viewModel(); } catch (e) { console.error(e); return { available: false, factions: [] }; } };

async function onAction(action, id, appInstance = null) {
  const f = id ? getFaction(id) : null;
  try {
    switch (action) {
      case "compact": await appInstance?.toggleCompact(); break;
      case "add": if (needWriter()) await editFaction(null); break;
      case "edit": if (f && needWriter()) await editFaction(f); break;
      case "open": if (f && needWriter()) await factionDialog(f); break;
      case "settings": if (needWriter()) await settingsDialog(); break;
      case "export": exportJSON(); break;
      case "import": if (needWriter()) importJSON(); break;
      case "resume-check": await openReview(); break;
      case "export-raw": if (meta.raw) saveFile(meta.raw, "application/json", `faction-attention-raw-${game.world.id || "world"}.json`); break;
      case "retry": await loadStore(); break;
    }
  } catch (e) { fail(e); }
}

export async function openTracker() {
  const Cls = (openTracker.Cls ??= makeAppClass());
  app ??= new Cls();
  await app.render({ force: true });
  return app;
}
bus.on("changed", () => { if (app?.rendered) app.render(); });

/* ---------- faction dialogs ---------- */

const pendingCollision = (f) => f.pendingTrace ?? null;

async function factionDialog(f) {
  const pend = pendingCollision(f);
  const c = await dialogForm({
    title: f.name, width: 480,
    content: `<h2><span class="fat-dot" style="background:${esc(f.color)}"></span> ${esc(f.name)}</h2><p>${esc(t(isReputation(f) ? "CurrentReputation" : "CurrentAttention"))}: <b>${esc(fmt(f, f.attention))}</b></p>`,
    buttons: [{ action: "collision", label: t("Collision"), default: true }, ...(pend ? [{ action: "trace", label: t("ResolveTraces") }] : []), { action: "event", label: t("StoryEvent") }, { action: "adjust", label: t("ManualAdjust") }, { action: "journal", label: t("OpenJournal") }, { action: "cancel", label: t("Close") }]
  });
  if (!c) return;
  if (c.action === "collision") await collisionDialog(f);
  else if (c.action === "trace" && pend) await traceDialog(f.id);
  else if (c.action === "event") await storyEventDialog(f);
  else if (c.action === "adjust") await adjustDialog(f);
  else if (c.action === "journal") await openFactionJournal(f);
}

function factionFields(v) {
  const m = v.modifier;
  const factionKeys = Object.entries(game.impmal?.config?.factions ?? {});
  const actors = game.actors.filter((a) => a.type === "character" || a.type === "patron");
  const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? "selected" : ""}>${esc(label)}</option>`;
  const reputation = `<fieldset class="fat-reputation"><legend>${esc(t("ReputationBinding"))}</legend><p class="hint">${esc(t("ReputationHint"))}</p>
    <div class="form-group"><label>${esc(t("InfluenceFaction"))}</label><select name="influenceKey">${option("", t("InfluenceOwn"), !v.influenceKey)}${factionKeys.map(([k, l]) => option(k, game.i18n.localize(l), v.influenceKey === k)).join("")}</select></div>
    <div class="fat-checklist">${actors.map((a) => `<label><input type="checkbox" name="actor-${a.id}" ${v.actorIds?.includes(a.id) ? "checked" : ""}> ${esc(a.name)} <small>${esc(t(`Actor_${a.type}`))}</small></label>`).join("")}</div></fieldset>`;
  return `<div class="form-group"><label>${esc(t("ScaleKind"))}</label><select name="kind">${option("attention", t("Kind_scale_attention"), !isReputation(v))}${option("reputation", t("Kind_scale_reputation"), isReputation(v))}</select></div>
  ${reputation}
  <div class="form-group"><label>${esc(t("FactionName"))}</label><input name="name" value="${esc(v.name)}" required></div>
  <div class="form-group"><label>${esc(t("ActivePopulation"))}</label><input name="activePopulation" type="number" min="1" value="${v.activePopulation}"></div>
  <div class="form-group"><label>${esc(t("AttentionDie"))}</label><input name="attentionDie" value="${esc(v.attentionDie)}" placeholder="${esc(t("DieExample"))}"></div>
  <div class="form-group"><label>${esc(t("ModifierType"))}</label><select name="modifierType"><option value="linear" ${m.type === "linear" ? "selected" : ""}>${esc(t("Linear"))}</option><option value="fixed" ${m.type === "fixed" ? "selected" : ""}>${esc(t("Fixed"))}</option></select></div>
  <div class="form-group"><label>${esc(t("ModifierMin"))}</label><input name="modifierMin" type="number" value="${m.min ?? 1}"></div>
  <div class="form-group"><label>${esc(t("ModifierMax"))}</label><input name="modifierMax" type="number" value="${m.max ?? 7}"></div>
  <div class="form-group"><label>${esc(t("ModifierValue"))}</label><input name="modifierValue" type="number" value="${m.value ?? 1}"></div>
  <div class="form-group"><label>${esc(t("CheckDifficulty"))}</label><input name="checkDifficulty" type="number" value="${v.checkDifficulty ?? ""}" placeholder="${esc(options().successThreshold)}"></div>
  <div class="form-group"><label>${esc(t("Color"))}</label><input name="color" type="color" value="${esc(v.color)}"></div>
  <div class="form-group"><label>${esc(t("Description"))}</label><textarea name="description">${esc(v.description)}</textarea></div>`;
}

/** Settings dialog helpers: multi-select skill checklist (system + compendia), drag & drop, label preview, scale rows. */
function wireSettings(root) {
  wireSkillPicker(root);
  wireScaleEditor(root);
}

function wireSkillPicker(root) {
  const input = root?.querySelector?.('[name="checkSkills"]');
  if (!input) return;
  const preview = root.querySelector(".fat-skills-preview");
  const entries = () => input.value.split(",").map(canonicalEntry).filter(Boolean);
  const refresh = () => { if (preview) preview.textContent = entries().map(skillLabel).join(" · "); };
  const add = (entry) => { const list = entries(); if (entry && !list.includes(entry)) list.push(entry); input.value = list.join(", "); refresh(); };
  input.addEventListener("input", refresh); refresh();

  const list = root.querySelector("[data-fat-list]");
  const filter = root.querySelector("[data-fat-filter]");
  const known = new Map();
  const addChoices = (choices) => {
    for (const c of choices) {
      if (known.has(c.value)) continue;
      known.set(c.value, c.label);
      const label = document.createElement("label");
      label.dataset.text = c.label.toLowerCase();
      const box = Object.assign(document.createElement("input"), { type: "checkbox", value: c.value });
      label.append(box, " ", c.label);
      list?.append(label);
    }
  };
  addChoices(systemSkillChoices());
  compendiumSkillChoices().then(addChoices).catch((e) => console.debug(`${ID} | compendium skills unavailable`, e));
  filter?.addEventListener("input", () => { const q = filter.value.trim().toLowerCase(); for (const l of list.children) l.hidden = q && !l.dataset.text.includes(q); });
  root.querySelector("[data-fat-addsel]")?.addEventListener("click", () => {
    for (const box of list.querySelectorAll("input:checked")) { add(box.value); box.checked = false; }
  });

  const zone = root.querySelector("[data-fat-drop]");
  zone?.addEventListener("dragover", (ev) => { ev.preventDefault(); zone.classList.add("over"); });
  zone?.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone?.addEventListener("drop", async (ev) => {
    ev.preventDefault(); zone.classList.remove("over");
    let data;
    try { const TE = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor; data = TE?.getDragEventData ? TE.getDragEventData(ev) : JSON.parse(ev.dataTransfer.getData("text/plain")); } catch { data = null; }
    if (data?.type !== "Item" || !data.uuid) { ui.notifications.warn(t("NotASkill")); return; }
    const entry = entryFromItem(await fromUuid(data.uuid));
    if (!entry) { ui.notifications.warn(t("NotASkill")); return; }
    add(entry);
  });
}

const scaleRow = (i, r) => `<tr><td><input name="sc-min-${i}" type="number" min="0" max="100" value="${r.min}" aria-label="${esc(t("ScaleFrom"))}"></td><td><input name="sc-max-${i}" type="number" min="0" max="100" value="${r.max}" aria-label="${esc(t("ScaleTo"))}"></td><td><input name="sc-label-${i}" value="${esc(r.label)}" aria-label="${esc(t("ScaleName"))}"></td><td><input name="sc-pen-${i}" type="number" min="0" step="0.5" value="${r.penalty}" aria-label="${esc(t("ScalePenalty"))}"></td><td><button type="button" data-fat-delrow title="${esc(t("Delete"))}" aria-label="${esc(t("Delete"))}">×</button></td></tr>`;

function wireScaleEditor(root) {
  const body = root?.querySelector?.("[data-fat-scale]");
  if (!body) return;
  let counter = 1000;
  body.addEventListener("click", (ev) => { const b = ev.target.closest("[data-fat-delrow]"); if (b && body.rows.length > 1) b.closest("tr").remove(); });
  root.querySelector("[data-fat-addrow]")?.addEventListener("click", () => {
    const last = body.rows[body.rows.length - 1];
    const lastMax = Number(last?.querySelector('[name^="sc-max-"]')?.value ?? -1);
    body.insertAdjacentHTML("beforeend", scaleRow(counter++, { min: Math.min(100, lastMax + 1), max: 100, label: "", penalty: 1 }));
  });
  root.querySelector("[data-fat-resetscale]")?.addEventListener("click", () => { body.innerHTML = defaultScale().map((r, i) => scaleRow(counter++, r)).join(""); });
}

function factionFromForm(base, x) {
  const kind = x.kind === "reputation" ? "reputation" : "attention";
  return makeFaction({
    ...base, kind, influenceKey: x.influenceKey ?? "", actorIds: Object.keys(x).filter((k) => k.startsWith("actor-") && x[k]).map((k) => k.slice(6)),
    // switching the kind starts from zero: the two scales do not mean the same thing
    attention: kind === (base.kind ?? "attention") ? base.attention : 0, name: String(x.name).trim() || t("NewFaction"), activePopulation: Number(x.activePopulation), attentionDie: String(x.attentionDie).trim(),
    modifier: x.modifierType === "fixed" ? { type: "fixed", value: Number(x.modifierValue) } : { type: "linear", min: Number(x.modifierMin), max: Number(x.modifierMax), value: Number(x.modifierValue) },
    checkDifficulty: x.checkDifficulty === "" ? null : Number(x.checkDifficulty), color: x.color, description: x.description
  });
}

export async function editFaction(f) {
  const base = f ? clone(f) : makeFaction({ name: t("NewFaction") });
  const ans = await dialogForm({ title: f ? t("EditFaction") : t("AddFaction"), width: 560, content: `<div class="fat-scroll">${factionFields(base)}</div>`, buttons: buttons(t("Save"), f ? [{ action: "delete", label: t("Delete") }] : []) });
  if (!ans || ans.action === "cancel") return;
  if (ans.action === "delete") {
    const sure = await dialogForm({ title: t("Delete"), content: `<p>${esc(t("DeleteConfirm", { name: f.name }))}</p>`, buttons: buttons(t("Delete")) });
    if (sure?.action !== "ok") return;
    try {
      await commit((d) => {
        if (d.activeCheck?.factionId === f.id) throw new ValidationError(t("ActiveCheckExists"));
        d.factions = d.factions.filter((x) => x.id !== f.id);
        d.events = d.events.filter((e) => e.factionId !== f.id);
      });
    } catch (e) { fail(e); }
    return;
  }
  try {
    const data = factionFromForm(base, ans.data);
    await commit((d) => {
      const cur = d.factions.find((x) => x.id === base.id);
      if (cur) Object.assign(cur, { ...data, id: cur.id, slug: cur.slug, slugAliases: cur.slugAliases, journalId: cur.journalId, attention: data.kind === cur.kind ? cur.attention : 0 });
      else { data.slug = uniqueSlug(makeSlug(data.name), takenSlugs(d)); d.factions.push(data); }
    });
  } catch (e) { fail(e); }
}

async function collisionDialog(f) {
  const ans = await dialogForm({
    title: `${t("Collision")} — ${f.name}`,
    content: `<p>${esc(t("CollisionDescription"))}</p><div class="form-group"><label>${esc(t("Losses"))}</label><input name="losses" type="number" min="0" value="0"></div><div class="form-group"><label>${esc(t("EventNotes"))}</label><textarea name="notes"></textarea></div><label><input type="checkbox" name="roll" checked> ${esc(t("RollFactionDie"))}: ${esc(f.attentionDie)}</label>`,
    buttons: buttons(t("Apply"))
  });
  if (ans?.action !== "ok") return;
  const losses = Number(ans.data.losses);
  if (!Number.isFinite(losses) || losses < 0 || ans.data.losses === "") { ui.notifications.error(t("InvalidLosses")); return; }
  try {
    let die = 0;
    if (ans.data.roll) { if (!DIE_RE.test(f.attentionDie)) throw new ValidationError(t("InvalidDie")); die = (await new Roll(f.attentionDie).evaluate()).total; }
    const out = await commit((d) => {
      const cur = d.factions.find((x) => x.id === f.id); if (!cur) return ABORT;
      const delta = collisionDelta({ population: cur.activePopulation, die, losses });
      const before = cur.attention; cur.attention = diceValue(cur, delta);
      cur.pendingTrace = { at: Date.now(), losses };
      return { delta, before, after: cur.attention };
    });
    if (out) {
      await logChange(f.id, { label: t("Collision"), detail: `${t("Losses")} ${losses}, ${f.attentionDie} = ${die}`, notes: ans.data.notes, before: out.before, after: out.after });
      await whisper(f.id, `${t("Collision")}: ${t("Losses")} ${losses}, d = ${die} → ${fmtDelta(f, out.after - out.before)}`); await traceDialog(f.id);
    }
  } catch (e) { fail(e); }
}

async function traceDialog(factionId) {
  const f = getFaction(factionId); if (!f) return;
  const o = options();
  const ans = await dialogForm({
    title: t("TraceQuestion"),
    content: `<p>${esc(t("TraceQuestion"))}</p><p>${esc(t("AttentionAfterCollision"))}: <b>${esc(fmt(f, f.attention))}</b></p><p>${esc(t("IfNoAttempt"))}: ×${esc(o.noAttemptMultiplier)}</p>`,
    buttons: [{ action: "attempt", label: t("AttemptTrace"), default: true }, { action: "none", label: t("NoAttempt") }, { action: "later", label: t("DecideLater") }]
  });
  if (!ans) return;
  try {
    if (ans.action === "attempt") await startGroupCheck(factionId, null);
    else if (ans.action === "none") {
      const mult = Number(o.noAttemptMultiplier);
      const out = await commit((d) => {
        const cur = d.factions.find((x) => x.id === factionId); if (!cur) return ABORT;
        const extra = noAttemptPenalty(currentModifier(cur, o), mult);
        const before = cur.attention;
        cur.attention = diceValue(cur, extra); cur.pendingTrace = null;
        return { extra, before, after: cur.attention };
      });
      if (out) {
        await logChange(factionId, { label: t("NoAttempt"), detail: `×${mult}`, before: out.before, after: out.after });
        await whisper(factionId, `${t("NoAttemptBreakdown")} ×${mult}: ${fmtDelta(f, out.after - out.before)}`);
      }
    }
  } catch (e) { fail(e); }
}

async function storyEventDialog(f) {
  const ans = await dialogForm({ title: t("StoryEvent"), content: `<div class="form-group"><label>${esc(t("EventName"))}</label><input name="name" required></div><div class="form-group"><label>${esc(t("EventNotes"))}</label><textarea name="notes"></textarea></div><div class="form-group"><label>${esc(t(isReputation(f) ? "ReputationChange" : "AttentionChange"))}</label><input name="delta" type="number" step="0.1" value="1"></div>`, buttons: buttons(t("Apply")) });
  if (ans?.action !== "ok") return;
  const delta = Number(ans.data.delta);
  if (!Number.isFinite(delta)) { ui.notifications.error(t("InvalidSettings")); return; }
  try {
    const out = await commit((d) => {
      const cur = d.factions.find((x) => x.id === f.id); if (!cur) return ABORT;
      const before = cur.attention; cur.attention = clampValue(cur, before + delta);
      return { before, after: cur.attention };
    });
    if (out) {
      await logChange(f.id, { label: `${t("StoryEvent")}: ${ans.data.name || "—"}`, notes: ans.data.notes, before: out.before, after: out.after });
      await whisper(f.id, `${ans.data.name}: ${fmtDelta(f, out.after - out.before)}`);
    }
  } catch (e) { fail(e); }
}

async function adjustDialog(f) {
  const ans = await dialogForm({ title: t("ManualAdjust"), content: `<div class="form-group"><label>${esc(t(isReputation(f) ? "NewReputation" : "NewAttention"))}</label><input name="value" type="number" min="${minValue(f)}" max="100" step="0.1" value="${f.attention}"></div><div class="form-group"><label>${esc(t("Reason"))}</label><textarea name="reason"></textarea></div>`, buttons: buttons(t("Save")) });
  if (ans?.action !== "ok") return;
  const v = Number(ans.data.value);
  if (ans.data.value === "" || !Number.isFinite(v) || v < minValue(f) || v > 100) { ui.notifications.error(t("InvalidSettings")); return; }
  try {
    const out = await commit((d) => {
      const cur = d.factions.find((x) => x.id === f.id); if (!cur) return ABORT;
      const before = cur.attention; cur.attention = v;
      return { before, after: v };
    });
    if (out) await logChange(f.id, { label: t("ManualAdjust"), notes: ans.data.reason, before: out.before, after: out.after });
  } catch (e) { fail(e); }
}

async function whisper(factionId, text) {
  if (!options().chatWhisperBreakdown) return;
  const f = getFaction(factionId); if (!f) return;
  await notifyGM(`<h3>${esc(f.name)} — ${esc(t("CalculationBreakdown"))}</h3><p>${esc(text)}</p><p>${esc(t("CurrentAttention"))}: <b>${esc(fmt(f, f.attention))}</b></p>`);
}

async function openFactionJournal(f) {
  const journal = await ensureLog(f.id);
  journal?.sheet.render(true);
}

/* ---------- settings ---------- */

async function settingsDialog() {
  const o = options();
  const native = hasNativeTest();
  const sel = (name, cur, list) => `<select name="${name}">${list.map(([v, l]) => `<option value="${v}" ${cur === v ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select>`;
  const num = (name, v, extra = "") => `<input name="${name}" type="number" value="${esc(v)}" ${extra}>`;
  const row = (label, input) => `<div class="form-group"><label>${esc(t(label))}</label>${input}</div>`;
  const chk = (name, v, label) => `<label><input type="checkbox" name="${name}" ${v ? "checked" : ""}> ${esc(t(label))}</label>`;
  const skillsBlock = `<fieldset class="fat-skills"><legend>${esc(t("SettingsSkills"))}</legend><p class="hint">${esc(t("SettingsSkillsHint"))}</p>
    <input name="checkSkills" value="${esc((o.checkSkills ?? []).join(", "))}" placeholder="${esc(t("SkillsExample"))}">
    <small class="fat-skills-preview" aria-live="polite"></small>
    <input type="search" data-fat-filter placeholder="${esc(t("FilterSkills"))}" aria-label="${esc(t("FilterSkills"))}">
    <div class="fat-checklist" data-fat-list role="group" aria-label="${esc(t("SettingsSkills"))}"></div>
    <button type="button" data-fat-addsel><i class="fa-solid fa-plus"></i> ${esc(t("AddSelected"))}</button>
    <div class="fat-dropzone" data-fat-drop tabindex="0">${esc(t("DropSkillHere"))}</div></fieldset>`;
  const scaleBlock = `<fieldset class="fat-scale"><legend>${esc(t("ScaleTitle"))}</legend><p class="hint">${esc(t("ScaleHint"))}</p>
    <table><thead><tr><th>${esc(t("ScaleFrom"))}</th><th>${esc(t("ScaleTo"))}</th><th>${esc(t("ScaleName"))}</th><th>${esc(t("ScalePenalty"))}</th><th></th></tr></thead><tbody data-fat-scale>${scaleOf(o).map((r, i) => scaleRow(i, r)).join("")}</tbody></table>
    <div class="fat-actions-row"><button type="button" data-fat-addrow><i class="fa-solid fa-plus"></i> ${esc(t("ScaleAddRow"))}</button><button type="button" data-fat-resetscale>${esc(t("ScaleReset"))}</button></div></fieldset>`;
  const names = repNames(o);
  const ranges = ["−100…−60", "−60…−30", "−30…−10", "−10…+10", "+10…+30", "+30…+60", "+60…+100"];
  const repBlock = `<fieldset><legend>${esc(t("ReputationScale"))}</legend>${names.map((n, i) => `<div class="form-group"><label>${ranges[i]}</label><input name="rep-${i}" value="${esc(n)}"></div>`).join("")}
    ${row("ReputationRounding", sel("repRounding", o.repRounding, [["floor", "RepFloor"], ["trunc", "RepTrunc"]]))}</fieldset>`;
  const content = `<div class="fat-scroll">${skillsBlock}${scaleBlock}${repBlock}
  ${row("Visibility", sel("visibility", o.visibility, [["gm", "VisibilityGM"], ["classified", "VisibilityClassified"], ["players", "VisibleToPlayers"]]))}
  ${row("NoAttemptMultiplier", num("noAttemptMultiplier", o.noAttemptMultiplier, 'step="0.05" min="0"'))}
  ${row("SuccessThreshold", num("successThreshold", o.successThreshold))}
  ${row("ModifierRounding", sel("modifierRounding", o.modifierRounding, [["round", "RoundNearest"], ["floor", "RoundDown"], ["ceil", "RoundUp"]]))}
  ${chk("criticalFailureEnabled", o.criticalFailureEnabled, "CriticalFailureEnabled")}<br>${chk("doubleOnCritical", o.doubleOnCritical, "DoublePenaltyOnCritical")}
  ${native ? `<p class="hint">${esc(t("RangeFromSystem"))}</p>` : `<p class="hint">${esc(t("RangeHint"))}</p>`}
  ${row("CritFailRange", `<input name="critFailRange" value="${esc(o.critFailRange)}" placeholder="99-100" ${native ? "disabled" : ""}>`)}
  ${row("CritSuccessRange", `<input name="critSuccessRange" value="${esc(o.critSuccessRange)}" placeholder="1-5" ${native ? "disabled" : ""}>`)}
  ${row("BonusThreshold", num("bonusThreshold", o.bonusThreshold))}
  ${row("BonusMode", sel("bonusMode", o.bonusMode, [["reduce", "ReduceAttention"], ["reset", "ResetAttention"], ["custom", "CustomDelta"]]))}
  ${row("BonusValue", num("bonusValue", o.bonusValue, 'step="0.1"'))}
  ${chk("chatWhisperBreakdown", o.chatWhisperBreakdown, "WhisperBreakdown")}</div>`;
  const ans = await dialogForm({ title: t("Settings"), width: 700, content, onRender: wireSettings, buttons: buttons(t("Save")) });
  if (ans?.action !== "ok") return;
  const x = ans.data;
  const idx = [...new Set(Object.keys(x).map((k) => k.match(/^sc-min-(\d+)$/)?.[1]).filter(Boolean))];
  const scale = idx.map((i) => ({ min: Number(x[`sc-min-${i}`]), max: Number(x[`sc-max-${i}`]), label: String(x[`sc-label-${i}`] ?? "").trim(), penalty: Number(x[`sc-pen-${i}`]) })).sort((a, b) => a.min - b.min);
  const tableError = checkFailureTable(scale.map((r) => ({ min: r.min, max: r.max, value: r.penalty })));
  if (tableError) { ui.notifications.error(`${t("InvalidScale")} ${tableError}`); return; }
  if (scale.some((r) => !r.label)) { ui.notifications.error(`${t("InvalidScale")} ${t("ScaleNameRequired")}`); return; }
  const next = {
    ...o, checkSkills: [...new Set(String(x.checkSkills ?? "").split(",").map(canonicalEntry).filter(Boolean))],
    visibility: x.visibility, scale, repRounding: x.repRounding,
    repNames: defaultRepNames().map((name, i) => { const typed = String(x[`rep-${i}`] ?? "").trim(); return typed === name ? "" : typed; }),
    noAttemptMultiplier: Number(x.noAttemptMultiplier), successThreshold: Number(x.successThreshold),
    modifierRounding: x.modifierRounding, criticalFailureEnabled: x.criticalFailureEnabled, doubleOnCritical: x.doubleOnCritical,
    critFailRange: x.critFailRange ?? o.critFailRange, critSuccessRange: x.critSuccessRange ?? o.critSuccessRange, bonusThreshold: Number(x.bonusThreshold),
    bonusMode: x.bonusMode, bonusValue: Number(x.bonusValue), chatWhisperBreakdown: x.chatWhisperBreakdown
  };
  if (![next.noAttemptMultiplier, next.successThreshold, next.bonusThreshold, next.bonusValue].every(Number.isFinite) || next.noAttemptMultiplier < 0) { ui.notifications.error(t("InvalidSettings")); return; }
  try { parseRanges(next.critFailRange); parseRanges(next.critSuccessRange); } catch (e) { ui.notifications.error(e.message); return; }
  for (const k of ["failureTable", "playerFields", "playerBarSegments", "criticalFailureMin", "criticalFailureMax"]) delete next[k];
  await game.settings.set(ID, "options", next);
  broadcastPublic();
  bus.emit("changed");
}

/* ---------- import / export ---------- */

export function exportJSON() {
  if (!game.user.isGM) return;
  saveFile(JSON.stringify({ ...clone(store), activeCheck: null }, null, 2), "application/json", `faction-attention-${game.world.id || "world"}.json`);
}

export function importJSON() {
  const input = document.createElement("input");
  input.type = "file"; input.accept = ".json,application/json";
  input.addEventListener("change", async () => {
    const file = input.files?.[0]; if (!file) return;
    try {
      const v = validateImport(JSON.parse(await file.text()));
      if (!v.valid) { ui.notifications.error(`${t("InvalidJSON")} ${v.errors.slice(0, 5).join("; ")}`); return; }
      const preview = sanitizeStore(v.data);
      await applyImport(preview);
    } catch (e) { console.error(e); ui.notifications.error(`${t("InvalidJSON")}: ${e.message}`); }
  });
  input.click();
}

export async function applyImport(preview, choose = null) {
  const ans = choose ?? await dialogForm({ title: t("Import"), content: `<p>${esc(t("ImportPreview"))}: ${preview.factions.length} ${esc(t("Factions"))}</p><p>${esc(t("ReplaceDataWarning"))}</p>`, buttons: [{ action: "replace", label: t("Replace") }, { action: "merge", label: t("Merge"), default: true }, { action: "cancel", label: t("Cancel") }] });
  if (!ans || ans.action === "cancel") return false;
  try {
    if (ans.action === "replace") exportJSON();
    return await commit((d) => {
      if (ans.action === "replace") {
        if (d.activeCheck) throw new ValidationError(t("ActiveCheckExists"));
        d.factions = clone(preview.factions).map((f) => ({ ...f, pendingTrace: null })); d.events = []; // revision stays: commit() increments the stored one
      } else {
        const taken = takenSlugs(d);
        for (const f of clone(preview.factions)) {
          if (d.factions.some((x) => x.id === f.id)) continue;
          f.slug = uniqueSlug(f.slug, taken); taken.add(f.slug); d.factions.push(f);
        }
      }
      return true;
    });
  } catch (e) { fail(e); return false; }
}
