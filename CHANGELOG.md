# Changelog

## 0.5.2
- Fixed: a failed trace check could not be confirmed while the faction's value was between two bands (9.1-9.9, 24.1-24.9 and so on). Such a value now takes the penalty of the next band up, the one the window shows.

## 0.5.1
- Classified notice now reads "Access Denied"; the Influence key is shared with drawings.

## 0.5.0
- The faction list scrolls inside the window.
- Two scale types: Scrutiny (the former attention scale, 0..100) and Reputation (-100..100) bound to ImpMal Influence.
- New player visibility mode: classified in the window, still available to drawings.

## 0.4.0
- **Faction log.** "Open log" opens a GM-only journal per faction. Every change appends a line there: collision (losses, die, notes), story event (name, notes), manual adjustment (reason), no-attempt penalty, trace-check result (group SL, each participant, GM edits, critical effects), discarded checks, always with the date and "% before → after". No history is kept inside the module itself.
- **Attention scale** is one editable table in Settings: range, name and the penalty added when a trace check fails. It replaces the hard-coded names and the JSON failure table, and applies to all factions at once. "Reset to default" restores the original seven bands.
- **Visibility** is a single switch: GM only, or visible to players (names, bars, percentages; band names and descriptions stay GM-only). The per-field options and bar segments are gone.
- **Skills:** the settings skill list is a filterable checklist (system skills + skills/specialisations from all Item compendia) with "Add selected", so several skills are added at once. Drag & drop still works.
- **Window:** no title or system name inside; the GM sees only "GM Mode"; players see no labels. The window remembers its size and position (per user, in the browser). A compact view (names, thin bars, percentages) is available to everyone via the corner button, with its own remembered size.

## 0.3.3
- **Skills for hiding traces are a module setting** (Settings window), not a per-faction field. The GM builds the list once: pick from the system's skills, from Item compendia (skills and specialisations), or drag a skill / specialisation in. When a check starts, players choose one of these (no choice dialog if there is one) and get the system's normal test dialog. Old per-faction skill lists are ignored.
- **No manual entry on WFRP / Imperium Maledictum.** If the system test cannot be started, the player sees an error instead of a manual SL dialog. Manual entry exists only for systems without a native test.
- **Settings and faction windows scroll** (the settings window was cut off and had no skills field).

## 0.3.2
- **Group threshold is inclusive:** success when group SL >= threshold (default 0), so a total of +0 succeeds. Existing per-faction thresholds now mean "at least"; lower or raise them by one if you relied on the old strict ">".
- **Critical success** (new): a submitted critical success cancels a critical failure in the group. It is also shown in the review window and the GM whisper.
- **Critical ranges for systems without a native test:** settings "Critical failure / success: die results" accept `19,20`, `18-20`, `1-5,20`. The player enters the die result and the module checks it. The old "mark as critical failure" checkbox and the 96-100 min/max fields are gone (old values are ignored).
- **WFRP4e/5e and Imperium Maledictum** take critical failure and critical success from the system's own test; the range fields are disabled with a hint.
- The review window shows a warning when nobody rolled (the group then counts as SL 0, which succeeds at threshold 0).

## 0.3.1
- **Real skill tests.** Imperium Maledictum: the player's check runs the system's own skill test (`actor.setupSkillTest`), e.g. Awareness, with its normal dialog and chat card; SL, fumble and the roll message id are taken from the test. WFRP4e/5e as before. The manual SL dialog is now only a fallback for other systems or a failed roll. With a single allowed skill there is no choice dialog.
- **Skills are picked, not typed.** The faction editor has an "add system skill" list (IM), a drop zone for skill items / specialisations dragged from a compendium or sheet, and a label preview. Entries: `awareness`, or `awareness:Surveillance` for a specialisation (resolved on the player's character; falls back to the base skill with a warning).
- **No history.** Removed the "Attention history" chart and stopped recording events in the store. The only record is the GM chat whisper (can be turned off in settings), which now also lists GM edits. Old stored events are left untouched but not used; imports ignore them.
- "Resolve traces" is driven by a pending-trace marker on the faction instead of an event.
- Faction rows are left-aligned and the bar track is always visible.

## 0.3.0
**Behaviour changes (intentional)**
- A participant who has not rolled (no answer or declined) counts as **SL 0** when the GM confirms the check. They are listed explicitly ("counted as 0") in the review window, the chat breakdown and the history. Previously an incomplete check could never succeed.
- Critical failure: any submitted critical makes the check a failure and doubles the penalty (if enabled) **unless the total group SL reaches the bonus threshold** (`>=`); then the critical is neutralised and the check is judged normally (success if SL > threshold, bonus applies, no doubling).
- GM edits of any participant's SL or critical flag (including entering a value for someone who did not roll) are recorded in the event history (from -> to).
- New action "Discard check (no consequences)", recorded in the history. Closing the review window keeps the check pending.
- Faction slugs are transliterated to Latin (`Мейнольф` -> `mejnolf`). Existing non-Latin slugs are migrated and kept as aliases, so old `@%старый-heat@` links keep working.
- The window no longer opens by itself on load (Alt+F or the module settings menu).

**Architecture**
- Full ApplicationV2 / DialogV2 UI; no jQuery, no Application V1. Split into `rules`, `state`, `checks`, `ui`, `util`, `main`.
- Every change goes through `commit()`: re-reads the store, adopts a newer revision, applies the change to a copy, writes. A stale edit can no longer be dropped silently.
- Only the active GM writes (an Assistant GM counts as a second GM). Other GMs get a read-only view that refreshes on `updateJournalEntry` and on active-GM change.
- Unreadable or newer-schema data: read-only mode with a red banner and "Export raw data"; the store is never overwritten.
- Schema 3. Schema 1/2 data is migrated; a raw backup is kept in the private journal flags.

**Fixes**
- Import "Replace" no longer fails when the file's revision is lower than the stored one.
- Faction/IO dialogs work (V1 `d.element` timing bug gone with V1).
- Real WFRP roll message id is kept separately from the result message id; results without a verifiable roll are accepted but flagged "not verified"; manual entries flagged.
- Player state and window are cleared when visibility is switched back to GM-only; enricher works on every client (incl. non-active GMs).
- Pending check requests are re-sent to a player who reconnects; the whispered request carries an "Answer" button; "resume" no longer re-posts chat.
- Chart x-axis is by event order. Missing `ModifierValue` key added; remaining hard-coded English strings localised; dead code removed.
- Faction delete; "Resolve traces" for a collision where the GM chose "decide later".

## 0.2.0 — development build
- Extracted pure game rules into `scripts/rules.mjs` and added Node tests (distributed separately).
- Replaced trace-failure modifier penalty with the configurable seven-band failure table and optional critical doubling.
- Enforced positive faction population and full no-attempt multiplier.
- Added nullable faction SL threshold with global fallback.
- Added schema 2 migration, persistent slugs and revision tracking.
- Added strict import validation and pre-replacement JSON export.
- Added stepped player bars, explicit declined/pending group-check states, editable GM result review and manual critical marking.
- Restricted result processing to the active GM and switched author checks to `ChatMessage.author`.
- Removed the legacy `renderJournalSheet` hook.
- Documented remaining V1 UI, journal, integration, multi-GM and runtime-test limitations.

## 0.1.0 — initial development build
- Initial independent faction attention tracker for Foundry VTT v14.
- Private JournalEntry persistence based on Faction Graph 0.4.0.
- Faction management, collision/story/manual events, trace check workflow, GM whisper breakdowns.
- Initial WFRP4e/5e roll path and manual fallback for other systems.
- RU/EN localization, chart, visibility settings and JSON import/export.
