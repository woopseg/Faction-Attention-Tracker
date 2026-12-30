/**
 * Reputation -> Imperium Maledictum Influence. Each bound faction owns one entry in the actor's
 * influence sources (marked with fatId); every other source is left exactly as it was.
 */
import { ID, t } from "./util.mjs";
import { store, options, canWrite } from "./state.mjs";
import { influenceTens } from "./rules.mjs";

export const influenceKeyOf = (f) => f.influenceKey || f.slug;

/** actorId -> influence key -> sources that should exist. */
export function desiredSources(factions, rounding, reason = (name) => name) {
  const out = new Map();
  for (const f of factions) {
    if (f.kind !== "reputation") continue;
    const value = influenceTens(f.attention, rounding);
    for (const actorId of f.actorIds) {
      const byKey = out.get(actorId) ?? out.set(actorId, {}).get(actorId);
      const list = (byKey[influenceKeyOf(f)] ??= []);
      if (value) list.push({ value, reason: reason(f.name), fatId: f.id });
    }
  }
  return out;
}

export function influenceUpdate(current, want, nameOf) {
  const update = {};
  const keys = new Set([...Object.keys(want), ...Object.keys(current).filter((k) => current[k]?.sources?.some((s) => s.fatId))]);
  for (const key of keys) {
    const sources = current[key]?.sources ?? [];
    const next = [...sources.filter((s) => !s.fatId), ...(want[key] ?? [])];
    const same = next.length === sources.length && next.every((s, i) => s.value === sources[i].value && s.reason === sources[i].reason && s.fatId === sources[i].fatId);
    if (same) continue;
    if (current[key]) update[`system.influence.factions.${key}.sources`] = next;
    else if (next.length) update[`system.influence.factions.${key}`] = { name: nameOf(key), sources: next, modifier: 0, notes: "" };
  }
  return update;
}

let queue = Promise.resolve();
export function syncInfluence() {
  queue = queue.then(async () => {
    if (game.system.id !== "impmal" || !canWrite()) return;
    const wanted = desiredSources(store.factions, options().repRounding, (name) => `${t("InfluenceReason")}: ${name}`);
    for (const actor of game.actors) {
      if (actor.type !== "character" && actor.type !== "patron") continue;
      const nameOf = (key) => game.impmal?.config?.factions?.[key] ?? store.factions.find((f) => influenceKeyOf(f) === key)?.name ?? key;
      const update = influenceUpdate(actor._source.system?.influence?.factions ?? {}, wanted.get(actor.id) ?? {}, nameOf);
      if (Object.keys(update).length) await actor.update(update);
    }
  }).catch((e) => console.error(`${ID} | Influence could not be updated`, e));
  return queue;
}
