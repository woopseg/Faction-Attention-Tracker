import { ID, SOCKET, t, esc, bus, fmt, CLASSIFIED } from "./util.mjs";
import { syncInfluence } from "./influence.mjs";
import { DEFAULTS, options, isActiveGM, meta, loadStore, persistMigration, refreshRole, onJournalChange, publicState, applyPublic, broadcastPublic, viewModel } from "./state.mjs";
import { handleAnswerMessage, handleRequestMessage, wireRequestButton, sendPendingCheckRequests } from "./checks.mjs";
import { openTracker } from "./ui.mjs";

/** @%slug-heat@ — current attention of a faction, as far as the viewer may see it. */
function registerEnricher() {
  const list = CONFIG.TextEditor?.enrichers;
  if (!Array.isArray(list)) { console.warn(`${ID} | CONFIG.TextEditor.enrichers not found: @%slug-heat@ is disabled`); return; }
  if (list.some((e) => e.id === `${ID}-heat`)) return;
  list.push({
    id: `${ID}-heat`, pattern: /@%([\p{L}\p{N}-]+)-heat@/giu,
    enricher: (match) => {
      const key = match[1].toLowerCase();
      const vm = viewModel();
      const f = vm.factions.find((x) => x.slug === key || x.aliases.includes(key));
      const span = document.createElement("span");
      span.dataset.fatHeat = key;
      span.textContent = vm.classified ? CLASSIFIED : f && vm.available && Number.isFinite(f.value) ? fmt(f, f.value) : "—";
      return span;
    }
  });
}

/** Best effort: re-render open journal sheets that show a heat value. */
let refreshTimer = null;
function refreshJournals() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    try {
      const inst = foundry.applications?.instances;
      if (!inst?.values) return;
      for (const a of inst.values()) if (a?.document?.documentName === "JournalEntry" && a.element?.querySelector?.("[data-fat-heat]")) a.render();
    } catch (e) { console.debug(`${ID} | journal refresh skipped`, e); }
  }, 250);
}

Hooks.once("init", () => {
  game.settings.register(ID, "options", { name: "Options", scope: "world", config: false, type: Object, default: foundry.utils.deepClone(DEFAULTS) });
  game.keybindings.register(ID, "open", {
    name: `${ID}.KeyOpen`, editable: [{ key: "KeyF", modifiers: ["Alt"] }],
    onDown: () => { openTracker(); return true; }, restricted: false, precedence: CONST.KEYBINDING_PRECEDENCE?.NORMAL
  });
  class OpenMenu extends foundry.applications.api.ApplicationV2 { async render() { await openTracker(); return this; } }
  game.settings.registerMenu(ID, "open", { name: `${ID}.ModuleTitle`, label: `${ID}.OpenTracker`, hint: `${ID}.OpenHint`, icon: "fa-solid fa-eye", restricted: false, type: OpenMenu });
});

Hooks.once("ready", async () => {
  registerEnricher();
  game.socket.on(SOCKET, (data) => {
    if (data?.type === "public-state") applyPublic(data.payload);
    else if (data?.type === "request-public-state" && meta.mode === "writer") broadcastPublic();
  });
  if (game.user.isGM) {
    try { await loadStore(); await persistMigration(); if (meta.mode === "writer") await sendPendingCheckRequests(); }
    catch (e) { console.error(`${ID} | load failed`, e); ui.notifications.error(t("StoreUnreadable")); }
    broadcastPublic();
    syncInfluence();
  } else game.socket.emit(SOCKET, { type: "request-public-state" });
});

for (const hook of ["updateJournalEntry"]) Hooks.on(hook, (doc) => onJournalChange(doc));
Hooks.on("createJournalEntry", async (doc) => { if (game.user.isGM && doc.getFlag?.(ID, "privateStore") === true && meta.mode !== "writer" && meta.mode !== "error") await loadStore(); });

Hooks.on("userConnected", async (user, connected) => {
  if (!game.user.isGM) return;
  const became = await refreshRole();
  if (became) { await sendPendingCheckRequests(); broadcastPublic(); }
  if (connected && meta.mode === "writer" && !user.isGM) setTimeout(() => { broadcastPublic(); sendPendingCheckRequests(user.id); }, 4000);
});

Hooks.on("createChatMessage", async (msg) => {
  try { handleRequestMessage(msg); await handleAnswerMessage(msg); } catch (e) { console.error(`${ID} | chat handler failed`, e); }
});
Hooks.on("renderChatMessageHTML", (msg, html) => { try { wireRequestButton(msg, html); } catch (e) { console.debug(e); } });

bus.on("changed", refreshJournals);
bus.on("changed", () => { if (game.ready && game.user.isGM) syncInfluence(); });
