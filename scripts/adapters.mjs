/**
 * Per-system skill handling. A faction's `skills` is a list of plain strings; each system reads them its own way.
 *
 * impmal  : "awareness" (base skill key)  or  "lore:Imperium" (specialisation: key + item name).
 *           The test is the system's own skill test: actor.setupSkillTest(...) (dialog, roll, chat card).
 * wfrp4e  : skill name as on the actor's skill item; actor.setupSkill(name, ...).
 * other   : no native test -> the caller falls back to manual SL entry.
 */
import { t } from "./util.mjs";

const sys = () => game.system.id;
const impConfig = () => globalThis.game?.impmal?.config?.skills ?? null;
const locImp = (key) => { const v = impConfig()?.[key]; return v ? game.i18n.localize(v) : key; };
const norm = (s) => String(s ?? "").trim().toLowerCase();

/** Skills offered in the "add skill" list of the faction editor. */
export function systemSkillChoices() {
  if (sys() === "impmal" && impConfig()) return Object.keys(impConfig()).map((key) => ({ value: key, label: locImp(key) })).sort((a, b) => a.label.localeCompare(b.label));
  return [];
}

/** Human label for a stored entry. */
export function skillLabel(entry) {
  const e = String(entry ?? "");
  if (sys() === "impmal" && impConfig()) {
    const [key, ...rest] = e.split(":");
    if (impConfig()[key]) return rest.length ? `${locImp(key)} (${rest.join(":").trim()})` : locImp(key);
  }
  return e;
}

/** Entry for a dragged/dropped Item document, or null when it is not a skill. */
export function entryFromItem(item) {
  return item ? entryFromData(item.type, item.name, item.system?.skill) : null;
}

const entryFromData = (type, name, skillKey) => {
  if (sys() === "impmal") return type === "specialisation" && skillKey ? `${skillKey}:${name}` : null;
  return type === "skill" ? name : null;
};

/** Skills and specialisations found in Item compendia (async; indexes are small). Sorted by label. */
export async function compendiumSkillChoices() {
  const out = new Map();
  for (const pack of game.packs ?? []) {
    if (pack.documentName !== "Item") continue;
    try {
      const index = await pack.getIndex({ fields: ["system.skill"] });
      for (const e of index) {
        const entry = entryFromData(e.type, e.name, e.system?.skill);
        if (entry && !out.has(entry)) out.set(entry, skillLabel(entry));
      }
    } catch (err) { console.debug("faction-attention-tracker | pack index skipped", pack.collection, err); }
  }
  return [...out].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Normalise what the GM typed ("Awareness", "awareness", "lore: Imperium") to a canonical entry. */
export function canonicalEntry(raw) {
  const e = String(raw ?? "").trim();
  if (!e) return "";
  if (sys() === "impmal" && impConfig()) {
    const cfg = impConfig();
    const [head, ...rest] = e.split(":");
    const key = Object.keys(cfg).find((k) => norm(k) === norm(head) || norm(locImp(k)) === norm(head));
    if (key) return rest.length && rest.join(":").trim() ? `${key}:${rest.join(":").trim()}` : key;
  }
  return e;
}

/** True when crits come from the system's own test (so the manual ranges are not used). */
export const hasNativeTest = () => (sys() === "impmal" && typeof game.impmal?.config === "object") || sys() === "wfrp4e";

/**
 * Run the system's own test for `entry` as `actor`.
 * Returns {sl, roll, critical, rollMessageId}, null when the player closed the system dialog,
 * or throws (the caller then offers manual entry).
 */
export async function rollSkill(actor, entry) {
  const append = ` — ${t("FactionAttentionCheck")}`;
  if (sys() === "impmal" && typeof actor.setupSkillTest === "function" && impConfig()) {
    const [key, ...rest] = String(entry).split(":");
    const name = rest.join(":").trim();
    if (!impConfig()[key]) throw new Error(`Unknown Imperium Maledictum skill "${entry}"`);
    let ref = { key };
    if (name) {
      const item = actor.items.find((i) => i.type === "specialisation" && i.name === name && i.system.skill === key);
      if (item) ref = { itemId: item.id, key };
      else ui.notifications.warn(t("SpecialisationMissing", { name }));
    }
    const test = await actor.setupSkillTest(ref, { appendTitle: append }, {}, true);
    if (!test) return null;
    const r = test.result ?? {};
    const sl = Number(r.SL);
    if (!Number.isFinite(sl)) throw new Error("Imperium Maledictum test returned no numeric SL");
    const roll = Number(r.roll);
    return { sl, roll: Number.isFinite(roll) ? roll : null, critical: !!r.fumble, criticalSuccess: !!r.critical, rollMessageId: test.context?.messageId || test.message?.id || null };
  }
  if (sys() === "wfrp4e" && typeof actor.setupSkill === "function") {
    const test = await actor.setupSkill(entry, { skipTargets: true, appendTitle: append });
    if (!test) return null;
    await test.roll();
    const raw = test.result || {};
    const sl = Number(raw.SL ?? raw.sl);
    if (!Number.isFinite(sl)) throw new Error("WFRP test returned no numeric SL");
    const is5e = typeof raw.fumble === "boolean" || typeof raw.critical === "boolean" || "displaySL" in raw;
    const roll = Number(raw.roll);
    return { sl, roll: Number.isFinite(roll) ? roll : null, critical: is5e ? !!raw.fumble : test.isCriticalFumble === "fumble", criticalSuccess: is5e ? !!raw.critical : test.isCriticalFumble === "critical", rollMessageId: test.message?.id || test.messageId || null };
  }
  throw new Error("NO_NATIVE_TEST");
}
