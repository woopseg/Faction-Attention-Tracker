/**
 * Store, settings, load/commit, read-only modes and the public (player) projection.
 *
 * Modes (GM clients only):
 *   writer - this client is the active GM; the only one that writes the private store.
 *   reader - another GM is active; this client shows the store read-only and refreshes on updateJournalEntry.
 *   error  - the stored data could not be read; nothing is ever written over it.
 */
import { SCHEMA_VERSION, DEFAULT_FAILURE_TABLE, DIE_RE, SLUG_RE, COLOR_RE, ValidationError, migrateStore, makeSlug, uniqueSlug, modifierAt, isReputation, clampValue, strength, reputationBand } from "./rules.mjs";
import { ID, SOCKET, t, uid, clone, clamp, bus } from "./util.mjs";

export const ABORT = Symbol("abort");
export const DEFAULTS = Object.freeze({
  noAttemptMultiplier: 1.25, successThreshold: 0, scale: null,
  doubleOnCritical: true, modifierRounding: "round",
  checkSkills: [], criticalFailureEnabled: true, critFailRange: "99-100", critSuccessRange: "1-5",
  bonusThreshold: 8, bonusMode: "reduce", bonusValue: 1,
  visibility: "gm", chatWhisperBreakdown: true, repNames: null, repRounding: "floor"
});

export const emptyStore = () => ({ schemaVersion: SCHEMA_VERSION, revision: 0, factions: [], events: [], activeCheck: null, updatedAt: 0 });
export const store = emptyStore();
export const meta = { mode: "none", error: null, raw: null, migratedFrom: null };
let journalId = null;
let selfWriting = false;
let publicCache = null; // what a player client holds

export function options() { return { ...clone(DEFAULTS), ...(game.settings.get(ID, "options") || {}) }; }

/* ---------- attention scale: ranges, names and trace-failure penalty in one table ---------- */

const BAND_KEYS = ["unknown", "rumors", "identifying", "watching", "search", "opposition", "priority"];
export function defaultScale(table = DEFAULT_FAILURE_TABLE) {
  const aligned = table.length === BAND_KEYS.length && table.every((r, i) => r.min === DEFAULT_FAILURE_TABLE[i].min && r.max === DEFAULT_FAILURE_TABLE[i].max);
  return table.map((r, i) => ({ min: r.min, max: r.max, label: aligned ? t(`Band_${BAND_KEYS[i]}`) : `${r.min}–${r.max}`, penalty: r.value }));
}
/** The scale in force. Older settings (a bare failureTable) are converted on the fly. */
export function scaleOf(o = options()) {
  if (Array.isArray(o.scale) && o.scale.length) return o.scale;
  return defaultScale(Array.isArray(o.failureTable) && o.failureTable.length ? o.failureTable : DEFAULT_FAILURE_TABLE);
}
export const failureTableOf = (o = options()) => scaleOf(o).map((r) => ({ min: r.min, max: r.max, value: r.penalty }));
export function bandLabel(value, o = options()) {
  const row = scaleOf(o).find((r) => value >= r.min && value <= r.max) ?? scaleOf(o).find((r) => value <= r.max);
  return row?.label ?? "";
}
export const isActiveGM = () => !!game.user?.isGM && game.users.activeGM?.isSelf === true;
export const canWrite = () => meta.mode === "writer";
export const getFaction = (id, s = store) => s.factions.find((f) => f.id === id);
export function roundingFn(o = options()) { return o.modifierRounding === "floor" ? Math.floor : o.modifierRounding === "ceil" ? Math.ceil : Math.round; }
export function currentModifier(f, o = options()) { return modifierAt(strength(f), f.modifier, roundingFn(o)); }

const REP_KEYS = ["enemy", "hostile", "wary", "neutral", "favour", "trust", "ally"];
export const defaultRepNames = () => REP_KEYS.map((k) => t(`Rep_${k}`));
export function repNames(o = options()) { return defaultRepNames().map((name, i) => o.repNames?.[i]?.trim() || name); }
export function thresholdFor(f, o = options()) { return f.checkDifficulty === null || f.checkDifficulty === undefined ? Number(o.successThreshold) : Number(f.checkDifficulty); }
export function takenSlugs(s = store, excludeId = null) {
  const set = new Set();
  for (const f of s.factions) if (f.id !== excludeId) { set.add(f.slug); for (const a of f.slugAliases ?? []) set.add(a); }
  return set;
}

/* ---------- faction / store sanitising (lenient: repairs instead of rejecting) ---------- */

export function makeFaction(data = {}, { strict = true } = {}) {
  let population = Number(data.activePopulation ?? 1);
  if (!Number.isFinite(population) || population < 1) {
    if (strict) throw new ValidationError(t("InvalidPopulation"), "activePopulation");
    population = 1;
  }
  const rawDie = data.attentionDie ?? "1d6";
  const die = typeof rawDie === "string" && DIE_RE.test(rawDie.trim()) ? rawDie.trim() : null;
  if (!die && strict) throw new ValidationError(t("InvalidDie"), "attentionDie");
  const m = data.modifier && typeof data.modifier === "object" ? data.modifier : {};
  const modifier = m.type === "fixed" ? { type: "fixed", value: Number(m.value) } : { type: "linear", min: Number(m.min ?? 1), max: Number(m.max ?? 7), value: Number(m.value ?? 1) };
  try { modifierAt(0, modifier); } catch (e) {
    if (strict) throw new ValidationError(t("InvalidModifier"), "modifier");
    modifier.type = "linear"; modifier.min = 1; modifier.max = 7;
  }
  const cd = data.checkDifficulty;
  return {
    id: data.id || uid(),
    slug: typeof data.slug === "string" && SLUG_RE.test(data.slug) ? data.slug : makeSlug(data.name),
    slugAliases: Array.isArray(data.slugAliases) ? data.slugAliases.filter((a) => typeof a === "string") : [],
    name: String(data.name || t("NewFaction")),
    activePopulation: population,
    attentionDie: die ?? "1d6",
    modifier,
    skills: Array.isArray(data.skills) ? data.skills.map(String) : [],
    checkDifficulty: cd === null || cd === undefined || cd === "" || !Number.isFinite(Number(cd)) ? null : Number(cd),
    kind: isReputation(data) ? "reputation" : "attention",
    influenceKey: typeof data.influenceKey === "string" ? data.influenceKey : "",
    actorIds: Array.isArray(data.actorIds) ? data.actorIds.filter((a) => typeof a === "string") : [],
    attention: clampValue(data, data.attention),
    color: typeof data.color === "string" && COLOR_RE.test(data.color) ? data.color : "#b88746",
    description: String(data.description || ""),
    journalId: data.journalId || null,
    pendingTrace: data.pendingTrace && typeof data.pendingTrace === "object" ? { at: Number(data.pendingTrace.at) || 0, losses: Number(data.pendingTrace.losses) || 0 } : null
  };
}

function sanitizeCheck(raw, factionIds) {
  if (!raw || typeof raw !== "object" || !factionIds.has(raw.factionId) || !Array.isArray(raw.participants)) return null;
  const check = clone(raw);
  check.id = String(check.id || uid());
  check.skills = Array.isArray(check.skills) ? check.skills.map(String) : [];
  const seen = new Set();
  check.participants = check.participants.filter((p) => p && typeof p.userId === "string" && !seen.has(p.userId) && seen.add(p.userId)).map((p) => ({
    userId: p.userId, actorId: String(p.actorId ?? ""), token: p.token || uid(),
    status: ["pending", "submitted", "declined"].includes(p.status) ? p.status : "pending",
    sl: Number.isFinite(Number(p.sl)) && p.sl !== null ? Number(p.sl) : null,
    roll: Number.isFinite(Number(p.roll)) && p.roll !== null ? Number(p.roll) : null,
    skill: String(p.skill || ""), critical: !!p.critical, criticalSuccess: !!p.criticalSuccess, rollMessageId: p.rollMessageId ?? null,
    verified: !!p.verified, source: p.source || null, gmEntered: !!p.gmEntered, gmEdited: !!p.gmEdited
  }));
  return check;
}

/** Any stored/imported object -> a usable schema-3 store. Throws ValidationError on an unreadable or newer schema. */
export function sanitizeStore(raw) {
  const migrated = migrateStore(raw);
  const factions = migrated.factions.filter((f) => f && typeof f === "object").map((f) => makeFaction(f, { strict: false }));
  const taken = new Set();
  for (const f of factions) { f.slug = uniqueSlug(f.slug, taken); taken.add(f.slug); }
  for (const f of factions) f.slugAliases = f.slugAliases.filter((a) => !taken.has(a) || a === f.slug).filter((a) => a !== f.slug);
  const ids = new Set(factions.map((f) => f.id));
  const events = migrated.events.filter((e) => e && typeof e === "object" && ids.has(e.factionId)).map((e) => ({ id: e.id || uid(), at: Number(e.at) || 0, ...e }));
  return { schemaVersion: SCHEMA_VERSION, revision: Number(migrated.revision) || 0, factions, events, activeCheck: sanitizeCheck(migrated.activeCheck, ids), updatedAt: Number(migrated.updatedAt) || 0 };
}

export function replaceStore(next) {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, next);
}

/* ---------- journal ---------- */

const findJournal = () => game.journal.find((j) => j.getFlag(ID, "privateStore") === true) ?? null;
const getJournal = () => (journalId && game.journal.get(journalId)) || findJournal();

async function createJournal() {
  const doc = await JournalEntry.create({
    name: t("PrivateStoreName"),
    pages: [{ name: t("PrivateStorePage"), type: "text", text: { content: `<p>${t("PrivateStoreNotice")}</p>` } }],
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    flags: { [ID]: { privateStore: true, schema: SCHEMA_VERSION } }
  });
  journalId = doc.id;
  return doc;
}

function enterError(err, raw) {
  console.error(`${ID} | stored data could not be read`, err);
  replaceStore(emptyStore());
  meta.mode = "error"; meta.error = err?.message || String(err); meta.raw = typeof raw === "string" ? raw : null;
  bus.emit("changed");
}

function parseRaw(raw) {
  const data = sanitizeStore(JSON.parse(raw));
  return data;
}

/** (Re)load the store from the private journal. Safe to call repeatedly. */
export async function loadStore() {
  if (!game.user.isGM) { meta.mode = "none"; return; }
  const writer = isActiveGM();
  let doc = findJournal();
  if (!doc && writer) doc = await createJournal();
  if (!doc) { replaceStore(emptyStore()); meta.mode = "reader"; meta.error = null; bus.emit("changed"); return; }
  journalId = doc.id;
  const raw = doc.getFlag(ID, "store");
  meta.error = null; meta.raw = null; meta.migratedFrom = null;
  if (raw === undefined || raw === null || raw === "") { replaceStore(emptyStore()); meta.mode = writer ? "writer" : "reader"; bus.emit("changed"); return; }
  try {
    const stored = JSON.parse(raw);
    const fromVersion = Number(stored?.schemaVersion) || 1;
    replaceStore(sanitizeStore(stored));
    meta.mode = writer ? "writer" : "reader";
    if (fromVersion < SCHEMA_VERSION) meta.migratedFrom = fromVersion;
  } catch (e) { enterError(e, raw); return; }
  bus.emit("changed");
}

/** Persist a migrated store once (with a raw backup of what was stored before). Writer only. */
export async function persistMigration() {
  if (meta.mode !== "writer" || meta.migratedFrom === null) return;
  const doc = getJournal(); if (!doc) return;
  const from = meta.migratedFrom;
  try {
    await doc.update({ [`flags.${ID}.storeBackupSchema${from}`]: doc.getFlag(ID, "store") }, { render: false });
    await commit(() => {});
    meta.migratedFrom = null;
    ui.notifications.info(t("MigratedNotice", { from }));
  } catch (e) { console.error(`${ID} | migration save failed`, e); }
}

/* ---------- commit ---------- */

let queue = Promise.resolve();
/**
 * Apply `fn(draft)` to a fresh copy of the store and persist it. Only the active GM can do this.
 * `fn` may return ABORT to skip the write; anything it throws leaves the real store untouched.
 */
export function commit(fn) {
  const run = async () => {
    if (meta.mode !== "writer") throw new ValidationError(t("ReadOnlyNotice"));
    const doc = getJournal();
    if (!doc) throw new ValidationError(t("StoreMissing"));
    const raw = doc.getFlag(ID, "store");
    if (typeof raw === "string") {
      let latest;
      try { latest = parseRaw(raw); } catch (e) { enterError(e, raw); throw new ValidationError(t("StoreUnreadable")); }
      if (latest.revision > store.revision) replaceStore(latest);
    }
    const draft = clone(store);
    const result = await fn(draft);
    if (result === ABORT) return undefined;
    draft.schemaVersion = SCHEMA_VERSION; draft.revision = store.revision + 1; draft.updatedAt = Date.now();
    selfWriting = true;
    try { await doc.update({ [`flags.${ID}.store`]: JSON.stringify(draft) }, { render: false }); } finally { selfWriting = false; }
    replaceStore(draft);
    bus.emit("changed");
    broadcastPublic();
    return result;
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

/* ---------- hooks that keep every GM in sync ---------- */

export function onJournalChange(doc) {
  if (!game.user.isGM || selfWriting || doc?.getFlag?.(ID, "privateStore") !== true) return;
  const raw = doc.getFlag(ID, "store");
  if (typeof raw !== "string") return;
  journalId = doc.id;
  try {
    const latest = parseRaw(raw);
    if (meta.mode === "error") return;
    if (meta.mode !== "writer" || latest.revision > store.revision) {
      replaceStore(latest);
      if (meta.mode === "none") meta.mode = "reader";
      bus.emit("changed");
    }
  } catch (e) { enterError(e, raw); }
}

/** Re-evaluate writer/reader after the set of connected GMs changed. Returns true when this client just became the writer. */
export async function refreshRole() {
  if (!game.user.isGM) return false;
  if (meta.mode === "writer" && !isActiveGM()) { meta.mode = "reader"; bus.emit("changed"); return false; }
  if ((meta.mode === "reader" || meta.mode === "none") && isActiveGM()) { await loadStore(); await persistMigration(); return meta.mode === "writer"; }
  return false;
}

/* ---------- public state for players ---------- */

/* "classified": the data still reaches the players (drawings can show it), only the tracker hides it. */
export function publicState() {
  const visibility = options().visibility;
  if (visibility !== "players" && visibility !== "classified") return null;
  return {
    classified: visibility === "classified",
    factions: store.factions.map((f) => ({ id: f.id, slug: f.slug, slugAliases: f.slugAliases ?? [], name: f.name, attention: f.attention, color: f.color, kind: f.kind, influenceKey: f.influenceKey })),
    updatedAt: store.updatedAt
  };
}

export function broadcastPublic() { if (meta.mode === "writer") game.socket.emit(SOCKET, { type: "public-state", payload: publicState() }); }

export function applyPublic(payload) {
  if (game.user.isGM) return;
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.factions)) publicCache = null;
  else publicCache = { factions: payload.factions, classified: !!payload.classified, updatedAt: payload.updatedAt || 0 };
  bus.emit("changed");
}

function viewOf(f, value, o, gm) {
  const out = { id: f.id, slug: f.slug, aliases: f.slugAliases ?? [], name: f.name, color: f.color, value, kind: isReputation(f) ? "reputation" : "attention", band: null, influenceKey: f.influenceKey || f.slug };
  if (value === null) return out;
  if (isReputation(f)) {
    out.bandIndex = reputationBand(value);
    out.bandCount = REP_KEYS.length;
    out.band = repNames(o)[out.bandIndex];
  } else if (gm) out.band = bandLabel(value, o);
  return out;
}

/** One shape for the window and the enricher, whoever is looking. */
export function viewModel() {
  const o = options();
  if (game.user.isGM) return { available: true, isGM: true, classified: false, factions: store.factions.map((f) => viewOf(f, f.attention, o, true)) };
  if (!publicCache) return { available: false, isGM: false, classified: false, factions: [] };
  return { available: true, isGM: false, classified: publicCache.classified, factions: publicCache.factions.map((f) => viewOf(f, Number.isFinite(f.attention) ? f.attention : null, o, false)) };
}
