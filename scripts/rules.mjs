/**
 * Pure game rules and data helpers for Faction Attention Tracker.
 * No Foundry globals here: everything is testable with `node --test`.
 */
export const SCHEMA_VERSION = 3;
export const MODIFIER_ROUNDING = Math.round;

export class ValidationError extends Error {
  constructor(message, field = null) { super(message); this.name = "ValidationError"; this.field = field; }
}

export const DEFAULT_FAILURE_TABLE = Object.freeze([
  { min: 0, max: 9, value: 1 }, { min: 10, max: 24, value: 2 },
  { min: 25, max: 39, value: 3 }, { min: 40, max: 59, value: 5 },
  { min: 60, max: 74, value: 7 }, { min: 75, max: 89, value: 9 },
  { min: 90, max: 100, value: 12 }
]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (v, min = 0, max = 100) => Math.min(max, Math.max(min, v));
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
export const DIE_RE = /^\d*d\d+$/i;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const COLOR_RE = /^#[0-9a-f]{6}$/i;
export const PARTICIPANT_STATUSES = Object.freeze(["pending", "submitted", "declined"]);

/* ------------------------------------------------------------------ */
/*  Scale kinds: "attention" (0..100) and "reputation" (-100..100)     */
/* ------------------------------------------------------------------ */

export const isReputation = (f) => f?.kind === "reputation";
export const minValue = (f) => (isReputation(f) ? -100 : 0);
export const clampValue = (f, v) => clamp(Number(v) || 0, minValue(f), 100);
/** Dice deltas are "trouble": they raise attention and lower reputation. -100 is the "reset" bonus. */
export function diceValue(f, delta) {
  if (!isReputation(f)) return clampValue(f, f.attention + delta);
  return delta <= -100 ? 0 : clampValue(f, f.attention - delta);
}
/** Penalty tables and modifiers are defined on 0..100: reputation uses the strength of the relation. */
export const strength = (f) => Math.abs(f.attention);
/** Whole tens of reputation, i.e. the Influence it grants. */
export function influenceTens(value, rounding = "floor") {
  const tens = Math.round(value * 1e6) / 1e7;
  return (rounding === "trunc" ? Math.trunc(tens) : Math.floor(tens)) || 0;
}
export const REPUTATION_BOUNDS = Object.freeze([-60, -30, -10, 10, 30, 60]);
export function reputationBand(value) {
  if (value <= -60) return 0;
  if (value <= -30) return 1;
  if (value <= -10) return 2;
  if (value < 10) return 3;
  if (value < 30) return 4;
  if (value < 60) return 5;
  return 6;
}

/* ------------------------------------------------------------------ */
/*  Collision, scale, modifiers                                       */
/* ------------------------------------------------------------------ */

export function collisionDelta({ population, die, losses = 0 }) {
  if (!finite(population) || population <= 0) throw new ValidationError("Population must be greater than zero.", "population");
  if (!finite(die) || die < 0) throw new ValidationError("Die result must be non-negative.", "die");
  if (!finite(losses) || losses < 0) throw new ValidationError("Losses must be non-negative.", "losses");
  return 50 / population * (die + losses);
}

export function attentionBand(value) {
  if (!finite(value) || value < 0 || value > 100) throw new ValidationError("Attention must be between 0 and 100.", "attention");
  if (value <= 9) return "unknown";
  if (value <= 24) return "rumors";
  if (value <= 39) return "identifying";
  if (value <= 59) return "watching";
  if (value <= 74) return "search";
  if (value <= 89) return "opposition";
  return "priority";
}

export function modifierAt(attention, modifier = {}, rounding = MODIFIER_ROUNDING) {
  if (!finite(attention) || attention < 0 || attention > 100) throw new ValidationError("Attention must be between 0 and 100.", "attention");
  if (modifier.type === "fixed") {
    if (!finite(modifier.value)) throw new ValidationError("Fixed modifier requires numeric value.", "modifier.value");
    return modifier.value;
  }
  if (modifier.type !== "linear") throw new ValidationError("Unknown modifier type.", "modifier.type");
  const min = modifier.min ?? 1, max = modifier.max ?? 7;
  if (!finite(min) || !finite(max) || max < min) throw new ValidationError("Invalid linear modifier range.", "modifier");
  return rounding(min + attention / 100 * (max - min));
}

export function noAttemptPenalty(modifier, multiplier) {
  if (!finite(modifier) || !finite(multiplier) || multiplier < 0) throw new ValidationError("Invalid no-attempt penalty inputs.");
  return modifier * multiplier;
}

export function failurePenalty(attentionBefore, table = DEFAULT_FAILURE_TABLE, { critical = false, doubleOnCritical = true } = {}) {
  if (!finite(attentionBefore) || attentionBefore < 0 || attentionBefore > 100) throw new ValidationError("Attention must be between 0 and 100.", "attentionBefore");
  if (!Array.isArray(table) || !table.length) throw new ValidationError("Failure table must not be empty.", "table");
  // Rows are whole numbers but attention may be fractional: 9.5 sits between 0-9 and 10-24. It belongs to the next band up,
  // the same one the window shows.
  const row = [...table].sort((a, b) => a.min - b.min).find((x) => attentionBefore <= x.max);
  if (!row || !finite(row.value) || row.value < 0) throw new ValidationError("Failure table does not cover attention value.", "table");
  return clamp(row.value * (critical && doubleOnCritical ? 2 : 1));
}

export function highSlBonus(total, { threshold = 8, mode = "reduce", value = 1 } = {}) {
  if (![total, threshold, value].every(finite)) throw new ValidationError("Bonus inputs must be finite.");
  if (total < threshold) return 0;
  if (mode === "reduce") return -Math.abs(value);
  if (mode === "reset") return -100;
  if (mode === "custom") return value;
  throw new ValidationError("Unknown bonus mode.", "mode");
}

/** A failure table must cover 0..100 without gaps or overlaps. Returns an error message or null. */
export function checkFailureTable(table) {
  if (!Array.isArray(table) || !table.length) return "Failure table must not be empty.";
  if (table.some((r) => !isObj(r) || ![r.min, r.max, r.value].every(finite) || r.min > r.max || r.value < 0)) return "Every row needs numeric min <= max and a non-negative value.";
  const rows = [...table].sort((a, b) => a.min - b.min);
  if (rows[0].min !== 0 || rows.at(-1).max !== 100) return "The table must start at 0 and end at 100.";
  for (let i = 1; i < rows.length; i++) if (rows[i].min !== rows[i - 1].max + 1) return "Rows must be contiguous (no gaps, no overlap).";
  return null;
}

/* ------------------------------------------------------------------ */
/*  Group check                                                       */
/* ------------------------------------------------------------------ */

/**
 * Parse a die-range setting: "19,20", "18-20", "1-5, 20", "" (none). Returns [[min,max],...]; throws ValidationError.
 */
export function parseRanges(text) {
  const src = String(text ?? "").trim();
  if (!src) return [];
  return src.split(/[,;]/).map((part) => {
    const m = part.trim().match(/^(\d+)\s*(?:[-\u2013\u2014]\s*(\d+))?$/);
    if (!m) throw new ValidationError(`Invalid range "${part.trim()}". Use 19,20 or 18-20.`, "range");
    const lo = Number(m[1]), hi = m[2] === undefined ? lo : Number(m[2]);
    if (hi < lo) throw new ValidationError(`Invalid range "${part.trim()}": the first number must not exceed the second.`, "range");
    return [lo, hi];
  });
}
export const inRanges = (n, ranges) => finite(n) && ranges.some(([lo, hi]) => n >= lo && n <= hi);

/**
 * Resolve a trace-covering group check at the moment the GM confirms it.
 *
 * - Participants who did not submit a roll (pending / declined) count as SL 0; they are listed in `zeroed`.
 * - Success when total >= threshold (a total of +0 succeeds at the default threshold 0).
 * - A critical failure by any submitted participant fails the check (and doubles the penalty when enabled) UNLESS it is
 *   neutralised: by any submitted critical success, or by a group SL that reaches the high-SL bonus threshold.
 *   A neutralised critical is ignored and the check is judged normally.
 * - Failure adds the table penalty for the attention before the penalty; success adds the high-SL bonus effect.
 *
 * `delta` is in attention points and is NOT clamped; the caller clamps the new attention to 0..100.
 */
export function resolveTraceCheck({
  participants = [], threshold = 0, criticalEnabled = true, attention,
  failureTable = DEFAULT_FAILURE_TABLE, doubleOnCritical = true,
  bonus = { threshold: 8, mode: "reduce", value: 1 }
} = {}) {
  if (!Array.isArray(participants) || !finite(threshold)) throw new ValidationError("Invalid group check input.");
  if (!finite(attention) || attention < 0 || attention > 100) throw new ValidationError("Attention must be between 0 and 100.", "attention");
  const accepted = participants.filter((p) => p.status === "submitted" && finite(p.sl));
  const zeroed = participants.filter((p) => !accepted.includes(p));
  const total = accepted.reduce((sum, p) => sum + p.sl, 0);
  const critical = !!criticalEnabled && accepted.some((p) => !!p.critical);
  const criticalSuccess = !!criticalEnabled && accepted.some((p) => !!p.criticalSuccess);
  const neutralizedBy = !critical ? null : criticalSuccess ? "success" : total >= bonus.threshold ? "bonus" : null;
  const criticalNeutralized = neutralizedBy !== null;
  const effectiveCritical = critical && !criticalNeutralized;
  const success = total >= threshold && !effectiveCritical;
  let delta;
  let kind;
  if (success) {
    delta = highSlBonus(total, bonus);
    kind = delta !== 0 ? "success-bonus" : "success";
  } else {
    delta = failurePenalty(attention, failureTable, { critical: effectiveCritical, doubleOnCritical });
    kind = effectiveCritical ? "failure-critical" : "failure";
  }
  return { total, threshold, accepted, zeroed, critical, criticalSuccess, neutralizedBy, criticalNeutralized, effectiveCritical, success, delta, kind };
}

/* ------------------------------------------------------------------ */
/*  Slugs                                                             */
/* ------------------------------------------------------------------ */

const TRANSLIT = Object.freeze({
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "j", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g"
});

/** Cyrillic -> Latin, other diacritics removed. Always returns lower-case ASCII letters/digits/spaces/punctuation. */
export function transliterate(text) {
  let out = "";
  for (const ch of String(text ?? "").normalize("NFC").toLowerCase()) out += ch in TRANSLIT ? TRANSLIT[ch] : ch;
  return out.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

export function makeSlug(value) {
  return transliterate(value).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "faction";
}

/** `base` made unique against `taken` (a Set of slugs and aliases) by numeric suffix. */
export function uniqueSlug(base, taken) {
  const root = SLUG_RE.test(base) ? base : makeSlug(base);
  let candidate = root;
  for (let n = 2; taken.has(candidate); n++) candidate = `${root}-${n}`;
  return candidate;
}

/* ------------------------------------------------------------------ */
/*  Store migration and validation                                    */
/* ------------------------------------------------------------------ */

/**
 * Bring any stored/exported object (schema 1, 2 or 3) to schema 3 without losing data.
 * - Schema < 3: a slug that is not plain ASCII (0.2.0 allowed Cyrillic, and mangled "й"/"ё") is regenerated by
 *   transliteration; the old slug stays as an alias so `@%old-heat@` keeps working.
 * - Schema 1: `checkDifficulty: 0` was the default, not an override: becomes null.
 * Throws ValidationError for a newer schema or a non-object.
 */
export function migrateStore(raw) {
  if (!isObj(raw)) throw new ValidationError("Root must be an object.");
  const version = Number(raw.schemaVersion) || 1;
  if (version > SCHEMA_VERSION) throw new ValidationError(`Data schema ${version} is newer than this module supports (${SCHEMA_VERSION}).`, "schemaVersion");
  const factionsIn = Array.isArray(raw.factions) ? raw.factions : null;
  if (!factionsIn) throw new ValidationError("factions must be an array.", "factions");
  const taken = new Set();
  const factions = [];
  for (const f of factionsIn) {
    if (!isObj(f)) { factions.push(f); continue; } // reported by validateStore
    const copy = { ...f };
    const aliases = Array.isArray(copy.slugAliases) ? copy.slugAliases.filter((a) => typeof a === "string") : [];
    if (typeof copy.slug !== "string" || !SLUG_RE.test(copy.slug)) {
      if (typeof copy.slug === "string" && copy.slug && !aliases.includes(copy.slug)) aliases.push(copy.slug);
      copy.slug = makeSlug(copy.name);
    }
    copy.slug = uniqueSlug(copy.slug, taken);
    taken.add(copy.slug);
    copy.slugAliases = aliases.filter((a) => a !== copy.slug);
    if (version < 2 && copy.checkDifficulty === 0) copy.checkDifficulty = null;
    if (copy.checkDifficulty === undefined) copy.checkDifficulty = null;
    factions.push(copy);
  }
  // an alias must not collide with another faction's slug
  const slugs = new Set(factions.filter(isObj).map((f) => f.slug));
  for (const f of factions) if (isObj(f)) f.slugAliases = [...new Set(f.slugAliases)].filter((a) => !slugs.has(a));
  return {
    ...raw,
    schemaVersion: SCHEMA_VERSION,
    revision: Number(raw.revision) || 0,
    factions,
    events: Array.isArray(raw.events) ? raw.events : [],
    activeCheck: raw.activeCheck ?? null,
    updatedAt: Number(raw.updatedAt) || 0
  };
}

function validateCheck(check, factionIds, errors) {
  if (check === null || check === undefined) return;
  if (!isObj(check)) { errors.push("activeCheck must be an object or null."); return; }
  if (typeof check.id !== "string" || !check.id) errors.push("activeCheck.id is required.");
  if (!factionIds.has(check.factionId)) errors.push("activeCheck references an unknown faction.");
  if (!Array.isArray(check.participants)) { errors.push("activeCheck.participants must be an array."); return; }
  const users = new Set();
  for (const [i, p] of check.participants.entries()) {
    const at = `activeCheck.participants[${i}]`;
    if (!isObj(p)) { errors.push(`${at} must be an object.`); continue; }
    if (typeof p.userId !== "string" || !p.userId) errors.push(`${at}.userId is required.`);
    else if (users.has(p.userId)) errors.push(`${at}.userId is duplicated.`); else users.add(p.userId);
    if (typeof p.actorId !== "string") errors.push(`${at}.actorId must be a string.`);
    if (!PARTICIPANT_STATUSES.includes(p.status)) errors.push(`${at}.status is invalid.`);
    if (p.sl !== null && p.sl !== undefined && !finite(p.sl)) errors.push(`${at}.sl must be a number or null.`);
  }
}

/**
 * Strict structural validation of a (migrated) store object.
 * Returns {valid, errors, data}. `allowActiveCheck` is true for the module's own store and false for imports.
 */
export function validateStore(raw, { allowActiveCheck = false } = {}) {
  let data;
  try { data = migrateStore(raw); } catch (e) {
    if (e instanceof ValidationError) return { valid: false, errors: [e.message], data: null };
    throw e;
  }
  const errors = [];
  const ids = new Set(), slugs = new Set();
  for (const [i, f] of data.factions.entries()) {
    const at = `factions[${i}]`;
    if (!isObj(f)) { errors.push(`${at} must be an object.`); continue; }
    if (typeof f.id !== "string" || !f.id.trim()) errors.push(`${at}.id is required.`);
    else if (ids.has(f.id)) errors.push(`${at}.id is duplicated.`); else ids.add(f.id);
    if (!SLUG_RE.test(f.slug)) errors.push(`${at}.slug is invalid.`);
    else if (slugs.has(f.slug)) errors.push(`${at}.slug is duplicated.`); else slugs.add(f.slug);
    if (typeof f.name !== "string" || !f.name.trim()) errors.push(`${at}.name is required.`);
    if (!finite(f.activePopulation) || f.activePopulation < 1) errors.push(`${at}.activePopulation must be >= 1.`);
    if (typeof f.attentionDie !== "string" || !DIE_RE.test(f.attentionDie)) errors.push(`${at}.attentionDie must match NdN.`);
    if (!finite(f.attention) || f.attention < minValue(f) || f.attention > 100) errors.push(`${at}.attention must be between ${minValue(f)} and 100.`);
    if (typeof f.color !== "string" || !COLOR_RE.test(f.color)) errors.push(`${at}.color must be #rrggbb.`);
    if (f.checkDifficulty !== null && !finite(f.checkDifficulty)) errors.push(`${at}.checkDifficulty must be a number or null.`);
    if (f.modifier === undefined) { /* sanitised to the default later */ }
    else if (!isObj(f.modifier) || (f.modifier.type !== "linear" && f.modifier.type !== "fixed")) errors.push(`${at}.modifier is invalid.`);
    else if (f.modifier.type === "fixed" && !finite(f.modifier.value)) errors.push(`${at}.modifier.value must be a number.`);
    else if (f.modifier.type === "linear" && (!finite(f.modifier.min ?? 1) || !finite(f.modifier.max ?? 7) || (f.modifier.max ?? 7) < (f.modifier.min ?? 1))) errors.push(`${at}.modifier range is invalid.`);
    if (f.skills !== undefined && (!Array.isArray(f.skills) || f.skills.some((s) => typeof s !== "string"))) errors.push(`${at}.skills must be an array of strings.`);
    if (f.description !== undefined && typeof f.description !== "string") errors.push(`${at}.description must be a string.`);
  }
  const takenAliases = new Set(slugs);
  for (const [i, f] of data.factions.entries()) {
    if (!isObj(f)) continue;
    for (const a of f.slugAliases ?? []) {
      if (!SLUG_RE.test(a) && !/^[\p{L}\p{N}-]+$/u.test(a)) errors.push(`factions[${i}].slugAliases contains an invalid value.`);
      if (takenAliases.has(a)) errors.push(`factions[${i}].slugAliases "${a}" collides with another slug.`);
      takenAliases.add(a);
    }
  }
  if (raw.events !== undefined && !Array.isArray(raw.events)) errors.push("events must be an array.");
  const eventIds = new Set();
  for (const [i, e] of data.events.entries()) {
    const at = `events[${i}]`;
    if (!isObj(e)) { errors.push(`${at} must be an object.`); continue; }
    if (typeof e.id !== "string" || !e.id) errors.push(`${at}.id is required.`);
    else if (eventIds.has(e.id)) errors.push(`${at}.id is duplicated.`); else eventIds.add(e.id);
    if (!ids.has(e.factionId)) errors.push(`${at} references unknown faction.`);
    if (!finite(e.at)) errors.push(`${at}.at must be a number.`);
    if (typeof e.type !== "string" || !e.type) errors.push(`${at}.type is required.`);
    for (const key of ["before", "after"]) if (e[key] !== undefined && (!finite(e[key]) || e[key] < -100 || e[key] > 100)) errors.push(`${at}.${key} must be between -100 and 100.`);
    for (const key of ["delta", "roll", "losses", "groupSL"]) if (e[key] !== undefined && e[key] !== null && !finite(e[key])) errors.push(`${at}.${key} must be a number.`);
    if (e.participants !== undefined && (!Array.isArray(e.participants) || e.participants.some((p) => !isObj(p)))) errors.push(`${at}.participants must be an array of objects.`);
  }
  if (allowActiveCheck) validateCheck(data.activeCheck, ids, errors);
  else data.activeCheck = null;
  return { valid: errors.length === 0, errors, data: errors.length ? null : data };
}

/** Import validation: same as a store but never carries an unfinished check. */
export const validateImport = (raw) => validateStore(raw, { allowActiveCheck: false });
