/** Per-faction log: a GM-only journal that receives a line for every change of attention. Active GM only. */
import { ID, t, esc, fmt, fmtDelta } from "./util.mjs";
import { commit, canWrite, getFaction, ABORT } from "./state.mjs";

let queue = Promise.resolve();

export async function ensureLog(factionId) {
  const f = getFaction(factionId);
  if (!f) return null;
  let journal = f.journalId ? game.journal.get(f.journalId) : null;
  if (journal) return journal;
  journal = await JournalEntry.create({
    name: `${f.name} — ${t("LogName")}`,
    pages: [{ name: t("LogName"), type: "text", text: { content: `<h2>${esc(f.name)}</h2><p>@%${f.slug}-heat@</p>` } }],
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE }, flags: { [ID]: { factionId: f.id } }
  });
  await commit((d) => { const cur = d.factions.find((x) => x.id === f.id); if (!cur) return ABORT; cur.journalId = journal.id; });
  return journal;
}

/**
 * Append one entry. `label` names the event; `detail` and `notes` are plain text; `before`/`after` are attention values.
 * Never throws: a log failure must not break the game flow.
 */
export function logChange(factionId, { label, detail = "", notes = "", before = null, after = null, extraHtml = "" }) {
  if (!canWrite()) return Promise.resolve();
  const stamp = new Date().toLocaleString();
  const f = getFaction(factionId);
  const change = Number.isFinite(before) && Number.isFinite(after) ? ` ${esc(t("AttentionChange"))}: <b>${fmtDelta(f, after - before)}</b> (${fmt(f, before)} → ${fmt(f, after)}).` : "";
  const html = `<p><strong>${esc(stamp)}</strong> — <em>${esc(label)}</em>${detail ? `: ${esc(detail)}.` : "."}${change}${notes ? `<br>${esc(notes)}` : ""}${extraHtml}</p>`;
  queue = queue.then(async () => {
    const journal = await ensureLog(factionId);
    if (!journal) return;
    let page = journal.pages.contents?.[0];
    if (!page) { await journal.createEmbeddedDocuments("JournalEntryPage", [{ name: t("LogName"), type: "text", text: { content: html } }]); return; }
    await page.update({ "text.content": `${page.text?.content ?? ""}${html}` });
  }).catch((e) => console.error(`${ID} | could not write the log`, e));
  return queue;
}
