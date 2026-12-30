/** Group trace check: GM side (start, collect, review, apply) and player side (prompt, roll, answer). */
import { resolveTraceCheck, parseRanges, inRanges } from "./rules.mjs";
import { ID, t, uid, clone, esc, sign, bus, dialogForm, gmRecipients, notifyGM, fmt, fmtDelta } from "./util.mjs";
import { diceValue, strength } from "./rules.mjs";
import { skillLabel, rollSkill as nativeRoll, hasNativeTest } from "./adapters.mjs";
import { logChange } from "./log.mjs";
import { store, meta, commit, ABORT, canWrite, getFaction, options, thresholdFor, failureTableOf } from "./state.mjs";

const userName = (id) => game.users.get(id)?.name || id;
const bonusOf = (o) => ({ threshold: Number(o.bonusThreshold), mode: o.bonusMode, value: Number(o.bonusValue) });

/* =============================== GM side =============================== */

export const eligibleUsers = () => game.users.filter((u) => u.active && !u.isGM && u.character);

export async function startGroupCheck(factionId, eventId = null) {
  if (!canWrite()) { ui.notifications.warn(t("ReadOnlyNotice")); return false; }
  const faction = getFaction(factionId);
  if (!faction) return false;
  if (store.activeCheck) { ui.notifications.warn(t("ActiveCheckExists")); return false; }
  const skills = (options().checkSkills ?? []).map(String);
  if (!skills.length) { ui.notifications.warn(t("NoSkills")); return false; }
  const users = eligibleUsers();
  if (!users.length) { ui.notifications.warn(t("NoActivePlayers")); return false; }
  const checkId = uid();
  const started = await commit((draft) => {
    if (draft.activeCheck) return ABORT;
    const fac = getFaction(factionId, draft); if (fac) fac.pendingTrace = null;
    draft.activeCheck = {
      id: checkId, factionId, eventId, createdAt: Date.now(), skills,
      participants: users.map((u) => ({ userId: u.id, actorId: u.character.id, token: uid(), status: "pending", sl: null, roll: null, skill: "", critical: false, criticalSuccess: false, rollMessageId: null, verified: false, source: null, gmEntered: false, gmEdited: false }))
    };
    return true;
  });
  if (!started) { ui.notifications.warn(t("ActiveCheckExists")); return false; }
  await sendPendingCheckRequests();
  await notifyGM(`<h3>${esc(t("GroupCheck"))}: ${esc(faction.name)}</h3><p>${esc(t("CheckStarted"))}</p>`);
  ui.notifications.info(t("CheckStarted"));
  bus.emit("check-started");
  return true;
}

/** Whisper the roll request to every (or one) pending, connected participant. Active GM only. */
export async function sendPendingCheckRequests(onlyUserId = null) {
  const check = store.activeCheck;
  if (!canWrite() || !check) return;
  const faction = getFaction(check.factionId);
  if (!faction) return;
  for (const p of check.participants.filter((x) => x.status === "pending" && (!onlyUserId || x.userId === onlyUserId))) {
    const user = game.users.get(p.userId);
    if (!user?.active || user.character?.id !== p.actorId) continue;
    await ChatMessage.create({
      content: `<p>${esc(t("GroupCheck"))}: ${esc(faction.name)} — ${esc(t("PlayersRollPrompt"))}</p><p><button type="button" data-fat-answer="${esc(p.token)}">${esc(t("AnswerCheck"))}</button></p>`,
      whisper: [p.userId],
      flags: { [ID]: { checkRequest: { checkId: check.id, factionId: faction.id, skills: check.skills, token: p.token, actorId: p.actorId } } }
    });
  }
}

/** Chat hook, active GM only: a player's answer arrives as a whispered message with a flag. */
export async function handleAnswerMessage(msg) {
  if (!canWrite() || !store.activeCheck) return;
  const authorId = msg.author?.id ?? msg.author;
  if (!authorId) return;
  const decline = msg.getFlag(ID, "checkDeclined");
  if (decline?.checkId === store.activeCheck.id) return receiveDecline(decline, authorId);
  const result = msg.getFlag(ID, "checkResult");
  if (result?.checkId === store.activeCheck.id) return receiveResult(result, authorId);
}

/** Does the claimed roll message exist, belong to the sender and look like the same roll? */
function verifyRoll(rollMessageId, authorId) {
  if (!rollMessageId) return { ok: true, verified: false };
  const rm = game.messages.get(rollMessageId);
  if (!rm) return { ok: true, verified: false };
  const rmAuthor = rm.author?.id ?? rm.author;
  if (rmAuthor !== authorId) return { ok: false, verified: false };
  return { ok: true, verified: true };
}

async function receiveResult(data, authorId) {
  const sender = game.users.get(authorId);
  const v = verifyRoll(data.rollMessageId, authorId);
  if (!v.ok) { console.warn(`${ID} | rejected a result: the roll message belongs to another user`); return; }
  const sl = Number(data.sl);
  if (!Number.isFinite(sl) || !sender?.character || sender.character.id !== data.actorId) return;
  const out = await commit((draft) => {
    const check = draft.activeCheck;
    if (!check || check.id !== data.checkId) return ABORT;
    const p = check.participants.find((x) => x.userId === authorId);
    if (!p || p.status !== "pending" || !data.token || p.token !== data.token || p.actorId !== data.actorId) return ABORT;
    Object.assign(p, {
      status: "submitted", sl, skill: String(data.skill || ""), critical: !!data.critical, criticalSuccess: !!data.criticalSuccess,
      roll: Number.isFinite(Number(data.roll)) && data.roll !== null ? Number(data.roll) : null,
      rollMessageId: data.rollMessageId ?? null, verified: v.verified, source: data.rollMessageId ? "roll" : "manual"
    });
    return { done: check.participants.every((x) => x.status !== "pending"), sl: p.sl };
  });
  if (!out) return;
  if (out.done) { await notifyGM(`<p>${esc(t("AllResponded"))}</p>`); bus.emit("open-review"); }
  else await notifyGM(`<p>${esc(sender.name)} ${esc(t("SubmittedResult"))}: ${sign(sl)} ${esc(t("SL"))}. ${esc(t("WaitingOthers"))}</p>`);
}

async function receiveDecline(data, authorId) {
  const out = await commit((draft) => {
    const check = draft.activeCheck;
    if (!check || check.id !== data.checkId) return ABORT;
    const p = check.participants.find((x) => x.userId === authorId);
    if (!p || p.status !== "pending" || p.token !== data.token || p.actorId !== data.actorId) return ABORT;
    p.status = "declined"; p.sl = null; p.skill = "";
    return { done: check.participants.every((x) => x.status !== "pending") };
  });
  if (out?.done) { await notifyGM(`<p>${esc(t("AllResponded"))}</p>`); bus.emit("open-review"); }
}

/* ---------- confirmation ---------- */

/**
 * entries: { [userId]: { sl: number|null, critical: boolean } } — the GM's final table.
 * A blank SL for a participant who has not rolled means "counts as 0" and is not recorded as a GM entry.
 */
export async function confirmCheck(checkId, entries) {
  const o = options();
  const out = await commit((draft) => {
    const check = draft.activeCheck;
    if (!check || check.id !== checkId) return ABORT;
    const f = getFaction(check.factionId, draft);
    if (!f) return ABORT;
    const edits = [];
    for (const p of check.participants) {
      const e = entries[p.userId];
      if (!e) continue;
      const counted = p.status === "submitted";
      const newSl = e.sl === null || e.sl === undefined || !Number.isFinite(Number(e.sl)) ? null : Number(e.sl);
      if (newSl !== null && (!counted || newSl !== p.sl)) {
        edits.push({ userId: p.userId, field: "sl", from: counted ? p.sl : null, to: newSl });
        if (!counted) Object.assign(p, { status: "submitted", gmEntered: true, source: "gm", verified: false });
        else p.gmEdited = true;
        p.sl = newSl;
      }
      if (p.status === "submitted" && !!e.critical !== !!p.critical) {
        edits.push({ userId: p.userId, field: "critical", from: !!p.critical, to: !!e.critical });
        p.critical = !!e.critical; p.gmEdited = true;
      }
      if (p.status === "submitted" && !!e.criticalSuccess !== !!p.criticalSuccess) {
        edits.push({ userId: p.userId, field: "criticalSuccess", from: !!p.criticalSuccess, to: !!e.criticalSuccess });
        p.criticalSuccess = !!e.criticalSuccess; p.gmEdited = true;
      }
    }
    const threshold = thresholdFor(f, o);
    const r = resolveTraceCheck({ participants: check.participants, threshold, criticalEnabled: !!o.criticalFailureEnabled, attention: strength(f), failureTable: failureTableOf(o), doubleOnCritical: !!o.doubleOnCritical, bonus: bonusOf(o) });
    const before = f.attention;
    f.attention = diceValue(f, r.delta);
    const rows = check.participants.map((p) => ({ name: userName(p.userId), status: p.status, sl: p.sl, skill: p.skill, critical: p.critical, criticalSuccess: p.criticalSuccess, gm: p.gmEntered || p.gmEdited }));
    draft.activeCheck = null;
    return { r, rows, kind: f.kind, factionId: f.id, name: f.name, before, after: f.attention, edits, zeroedNames: r.zeroed.map((p) => userName(p.userId)) };
  });
  if (!out) return null;
  const people = out.rows.map((p) => p.status === "submitted" ? `${p.name} ${sign(p.sl)}${p.skill ? ` (${skillLabel(p.skill)})` : ""}${p.critical ? ` ${t("Critical")}` : ""}${p.criticalSuccess ? ` ${t("CriticalSuccess")}` : ""}${p.gm ? ` [${t("FlagGM")}]` : ""}` : `${p.name} — ${t("NotRolledPending")}`).join("; ");
  await logChange(out.factionId, { label: t(`Kind_${out.r.kind}`), detail: `${t("GroupSL")} ${sign(out.r.total)}, ${t("Threshold")} ${out.r.threshold}. ${people}`, notes: out.edits.length ? `${t("GMEdits")}: ${out.edits.length}` : "", before: out.before, after: out.after });
  if (options().chatWhisperBreakdown) await whisperCheckBreakdown(out);
  return out;
}

export async function discardCheck(checkId) {
  const out = await commit((draft) => {
    const check = draft.activeCheck;
    if (!check || check.id !== checkId) return ABORT;
    const f = getFaction(check.factionId, draft);
    draft.activeCheck = null;
    return f ? { id: f.id, attention: f.attention } : true;
  });
  if (out && out.id) await logChange(out.id, { label: t("DiscardCheck"), before: out.attention, after: out.attention });
  return !!out;
}

async function whisperCheckBreakdown({ r, kind, name, before, after, zeroedNames, edits }) {
  const reason = t(`Kind_${r.kind}`);
  const lines = [
    `<p>${esc(reason)}. ${esc(t("GroupSL"))}: <b>${sign(r.total)}</b> (${esc(t("Threshold"))}: ${r.threshold}).</p>`,
    r.criticalNeutralized ? `<p>${esc(t(r.neutralizedBy === "success" ? "CriticalNeutralizedBySuccess" : "CriticalNeutralized"))}</p>` : "",
    r.criticalSuccess ? `<p>${esc(t("HasCriticalSuccess"))}</p>` : "",
    zeroedNames.length ? `<p>${esc(t("CountedAsZero"))}: ${esc(zeroedNames.join(", "))}</p>` : "",
    edits.length ? `<p>${esc(t("GMEdits"))}: ${esc(edits.map((e) => e.field !== "sl" ? `${userName(e.userId)}: ${t(e.field === "critical" ? "Critical" : "CriticalSuccess")} ${e.from ? "✓" : "—"} → ${e.to ? "✓" : "—"}` : `${userName(e.userId)}: ${t("SL")} ${e.from === null ? "—" : sign(e.from)} → ${sign(e.to)}`).join("; "))}</p>` : "",
    `<p>${esc(t("AttentionChange"))}: ${fmtDelta({ kind }, after - before)} (${fmt({ kind }, before)} → ${fmt({ kind }, after)})</p>`
  ];
  await notifyGM(`<h3>${esc(name)} — ${esc(t("CalculationBreakdown"))}</h3>${lines.join("")}`);
}

/* =============================== Review window =============================== */

let reviewApp = null;

function makeReviewClass() {
  const { ApplicationV2 } = foundry.applications.api;
  return class FactionCheckReview extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: `${ID}-review`, classes: ["faction-attention", "fat-review-window"], tag: "div",
      window: { title: `${ID}.ConfirmResult`, icon: "fa-solid fa-people-group", resizable: true }, position: { width: 760, height: "auto" }
    };
    root = null;
    draft = {};

    async _renderHTML() {
      if (!this.root) {
        this.root = document.createElement("section");
        this.root.className = "fat-review";
        this.root.addEventListener("input", () => { this.captureDraft(); this.updatePreview(); });
        this.root.addEventListener("click", (ev) => { const b = ev.target.closest("[data-act]"); if (b) this.act(b.dataset.act); });
      }
      this.captureDraft();
      this.root.innerHTML = this.html();
      return this.root;
    }
    _replaceHTML(result, content) { if (result.parentNode !== content) content.replaceChildren(result); }
    _onRender() { this.updatePreview(); }
    async _onClose() { this.root = null; reviewApp = null; }

    captureDraft() {
      if (!this.root) return;
      for (const row of this.root.querySelectorAll("tr[data-user]")) {
        const sl = row.querySelector("input.fat-sl"), cr = row.querySelector("input.fat-crit"), cs = row.querySelector("input.fat-critok");
        if (sl) this.draft[row.dataset.user] = { sl: sl.value, critical: !!cr?.checked, criticalSuccess: !!cs?.checked };
      }
    }

    html() {
      const check = store.activeCheck;
      if (!check) return `<p>${esc(t("NoActiveCheck"))}</p>`;
      const f = getFaction(check.factionId);
      const rows = check.participants.map((p) => {
        const d = this.draft[p.userId];
        const counted = p.status === "submitted";
        const slVal = d ? d.sl : counted ? String(p.sl) : "";
        const crit = d ? d.critical : p.critical;
        const critOk = d ? d.criticalSuccess : p.criticalSuccess;
        const flags = [
          counted && p.source === "manual" ? t("FlagManual") : "", counted && p.source === "roll" && !p.verified ? t("FlagUnverified") : "",
          p.gmEntered ? t("FlagGM") : "",
          !counted ? (p.status === "declined" ? t("NotRolledDeclined") : t("NotRolledPending")) : ""
        ].filter(Boolean).map((x) => `<span class="fat-flag">${esc(x)}</span>`).join(" ");
        return `<tr data-user="${esc(p.userId)}" data-status="${p.status}"><td>${esc(userName(p.userId))}</td><td>${esc(t(p.status === "submitted" ? "StatusSubmitted" : p.status === "declined" ? "StatusDeclined" : "StatusPending"))}</td><td>${esc(p.skill ? skillLabel(p.skill) : "—")}</td>
          <td><input class="fat-sl" type="number" step="1" value="${esc(slVal)}" placeholder="0" aria-label="${esc(t("SL"))}"></td>
          <td><input class="fat-crit" type="checkbox" ${crit ? "checked" : ""} aria-label="${esc(t("Critical"))}"></td><td><input class="fat-critok" type="checkbox" ${critOk ? "checked" : ""} aria-label="${esc(t("CriticalSuccess"))}"></td><td>${flags}</td></tr>`;
      }).join("");
      return `<h3>${esc(f?.name ?? "")}</h3>
        <p class="hint">${esc(t("ReviewHint"))}</p>
        <table class="fat-check-table"><thead><tr><th>${esc(t("Participant"))}</th><th>${esc(t("Status"))}</th><th>${esc(t("Skill"))}</th><th>${esc(t("SL"))}</th><th>${esc(t("Critical"))}</th><th>${esc(t("CriticalSuccess"))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>
        <div class="fat-preview" role="status" aria-live="polite"></div>
        <footer class="fat-actions-row"><button type="button" data-act="confirm"><i class="fa-solid fa-check"></i> ${esc(t("ConfirmAndApply"))}</button><button type="button" data-act="discard"><i class="fa-solid fa-trash"></i> ${esc(t("DiscardCheck"))}</button><button type="button" data-act="close">${esc(t("KeepPending"))}</button></footer>`;
    }

    /** Entries as currently typed in the table. */
    collect() {
      const check = store.activeCheck;
      const entries = {};
      for (const row of this.root.querySelectorAll("tr[data-user]")) {
        const p = check?.participants.find((x) => x.userId === row.dataset.user);
        if (!p) continue;
        const raw = row.querySelector("input.fat-sl").value.trim();
        const critical = row.querySelector("input.fat-crit").checked;
        const criticalSuccess = row.querySelector("input.fat-critok").checked;
        let sl = raw === "" ? null : Number(raw);
        if (sl !== null && !Number.isFinite(sl)) sl = null;
        if (sl === null && p.status === "submitted") sl = p.sl; // blank on a submitted row = keep the received value
        entries[p.userId] = { sl, critical, criticalSuccess };
      }
      return entries;
    }

    updatePreview() {
      const box = this.root?.querySelector(".fat-preview");
      const check = store.activeCheck;
      if (!box || !check) return;
      const f = getFaction(check.factionId);
      if (!f) return;
      const o = options();
      const entries = this.collect();
      const participants = check.participants.map((p) => {
        const e = entries[p.userId];
        const counted = p.status === "submitted" || (e && e.sl !== null);
        return { userId: p.userId, status: counted ? "submitted" : p.status, sl: counted ? e.sl : null, critical: counted ? e.critical : false, criticalSuccess: counted ? e.criticalSuccess : false };
      });
      let r;
      try { r = resolveTraceCheck({ participants, threshold: thresholdFor(f, o), criticalEnabled: !!o.criticalFailureEnabled, attention: strength(f), failureTable: failureTableOf(o), doubleOnCritical: !!o.doubleOnCritical, bonus: bonusOf(o) }); } catch (e) { box.textContent = e.message; return; }
      const after = diceValue(f, r.delta);
      box.innerHTML = `<b>${esc(t("GroupSL"))}: ${sign(r.total)}</b> · ${esc(t("Threshold"))}: ${r.threshold} → <b>${esc(t(`Kind_${r.kind}`))}</b>${r.criticalNeutralized ? ` · ${esc(t(r.neutralizedBy === "success" ? "CriticalNeutralizedBySuccess" : "CriticalNeutralized"))}` : ""}${r.accepted.length ? "" : `<br><b>${esc(t("NoRollsWarning"))}</b>`}<br>${esc(t("AttentionChange"))}: ${fmtDelta(f, after - f.attention)} (${fmt(f, f.attention)} → ${fmt(f, after)})${r.zeroed.length ? `<br>${esc(t("CountedAsZero"))}: ${esc(r.zeroed.map((p) => userName(p.userId)).join(", "))}` : ""}`;
    }

    async act(action) {
      const check = store.activeCheck;
      if (action === "close") return this.close();
      if (!check) return this.close();
      if (!canWrite()) { ui.notifications.warn(t("ReadOnlyNotice")); return; }
      if (action === "confirm") {
        const res = await confirmCheck(check.id, this.collect());
        if (res) this.close();
      } else if (action === "discard") {
        const ans = await dialogForm({ title: t("DiscardCheck"), content: `<p>${esc(t("DiscardConfirm"))}</p>`, buttons: [{ action: "ok", label: t("DiscardCheck"), default: true }, { action: "cancel", label: t("Cancel") }] });
        if (ans?.action === "ok" && await discardCheck(check.id)) this.close();
      }
    }
  };
}

export async function openReview() {
  if (!game.user.isGM) return;
  const Cls = (openReview.Cls ??= makeReviewClass());
  reviewApp ??= new Cls();
  await reviewApp.render({ force: true });
  return reviewApp;
}
bus.on("changed", () => { if (reviewApp?.rendered) { if (!store.activeCheck) reviewApp.close(); else reviewApp.render(); } });
bus.on("open-review", () => { if (canWrite()) openReview(); });

/* =============================== Player side =============================== */

const openPrompts = new Set();
const answered = new Set();

const toGMs = (extra) => ({ whisper: gmRecipients(), ...extra });

export async function playerCheckPrompt(req) {
  if (game.user.isGM || !req?.token || !req.skills?.length) return;
  const actor = game.user.character;
  if (!actor || actor.id !== req.actorId) return;
  if (openPrompts.has(req.token) || answered.has(req.token)) return;
  openPrompts.add(req.token);
  try {
    let skill = req.skills[0];
    if (req.skills.length > 1) {
      const options = req.skills.map((s) => `<option value="${esc(s)}">${esc(skillLabel(s))}</option>`).join("");
      const choice = await dialogForm({
        title: t("GroupCheck"), width: 440,
        content: `<p>${esc(t("ChooseSkillPrompt"))}</p><div class="form-group"><label>${esc(t("Skill"))}</label><select name="skill">${options}</select></div>`,
        buttons: [{ action: "roll", label: t("Roll"), default: true }, { action: "decline", label: t("DeclineRoll") }]
      });
      if (!choice) return;
      if (choice.action === "decline") return decline(req, actor);
      skill = choice.data.skill;
    }
    let result = null;
    try { result = await nativeRoll(actor, skill); } catch (e) {
      if (e.message === "NO_NATIVE_TEST" || !hasNativeTest()) result = await manualPrompt();
      else { console.error(`${ID} | system roll failed`, e); ui.notifications.error(t("RollFailedNative", { skill: skillLabel(skill) })); return; }
    }
    if (!result) return; // closed the system dialog: the request stays open, the chat button re-opens it
    await ChatMessage.create({
      content: `<p>${esc(t("GroupCheck"))} — ${esc(skillLabel(skill))}: ${sign(result.sl)} ${esc(t("SL"))}</p>`, speaker: ChatMessage.getSpeaker({ actor }),
      ...toGMs({ flags: { [ID]: { checkResult: { checkId: req.checkId, token: req.token, actorId: actor.id, skill, ...result } } } })
    });
    answered.add(req.token);
    ui.notifications.info(t("ResultSent"));
  } catch (e) { console.error(`${ID} | player prompt failed`, e); ui.notifications.error(t("RollFailed")); }
  finally { openPrompts.delete(req.token); }
}

async function decline(req, actor) {
  await ChatMessage.create({ content: `<p>${esc(t("RollDeclined"))}</p>`, speaker: ChatMessage.getSpeaker({ actor }), ...toGMs({ flags: { [ID]: { checkDeclined: { checkId: req.checkId, token: req.token, actorId: actor.id } } } }) });
  answered.add(req.token);
}

async function manualPrompt() {
  const o = options();
  let fail, ok;
  try { fail = parseRanges(o.critFailRange); ok = parseRanges(o.critSuccessRange); } catch { fail = []; ok = []; }
  const hint = [o.critFailRange ? `${t("CriticalFailure")}: ${o.critFailRange}` : "", o.critSuccessRange ? `${t("CriticalSuccess")}: ${o.critSuccessRange}` : ""].filter(Boolean).join(" · ");
  const ans = await dialogForm({
    title: t("ManualResult"), width: 420,
    content: `<div class="form-group"><label>${esc(t("EnterSL"))}</label><input name="sl" type="number" step="1" value="0"></div><div class="form-group"><label>${esc(t("ManualDie"))}</label><input name="roll" type="number" min="1" step="1" placeholder="${esc(t("Optional"))}"></div>${hint ? `<p class="hint">${esc(t("CritRangesAre"))} ${esc(hint)}</p>` : ""}`,
    buttons: [{ action: "ok", label: t("Send"), default: true }, { action: "cancel", label: t("Cancel") }]
  });
  if (!ans || ans.action !== "ok") return null;
  const sl = Number(ans.data.sl);
  const roll = ans.data.roll === "" ? null : Number(ans.data.roll);
  if (!Number.isFinite(sl) || ans.data.sl === "" || (roll !== null && (!Number.isInteger(roll) || roll < 1))) { ui.notifications.error(t("InvalidManualResult")); return manualPrompt(); }
  return { sl, roll, critical: inRanges(roll, fail), criticalSuccess: inRanges(roll, ok), rollMessageId: null };
}

/** Chat hook, players: a request from a GM. */
export function handleRequestMessage(msg) {
  const request = msg.getFlag(ID, "checkRequest");
  const author = msg.author?.id ? msg.author : game.users.get(msg.author);
  if (request && !game.user.isGM && Array.isArray(msg.whisper) && msg.whisper.includes(game.user.id) && author?.isGM) playerCheckPrompt(request);
}

/** Lets the "Answer" button inside the whispered request re-open the prompt if the dialog was closed. */
export function wireRequestButton(msg, html) {
  const request = msg.getFlag?.(ID, "checkRequest");
  if (!request || game.user.isGM) return;
  const el = html?.querySelector ? html : html?.[0];
  el?.querySelector?.("[data-fat-answer]")?.addEventListener("click", () => playerCheckPrompt(request));
}
