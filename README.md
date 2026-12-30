# Faction Attention Tracker

**Version:** 0.5.2 · **Foundry VTT:** v14 · **Languages:** English, Russian
**Systems:** Imperium Maledictum and WFRP 4e/5e use the system's own skill test; other systems use manual SL entry.

A GM tool that tracks how much attention each faction pays to the party. Collisions raise attention, the group can try to cover its traces with a group check, failures and ignored traces raise it further.

## Install and use

1. Extract `faction-attention-tracker` into `Data/modules/` and enable it.
2. Press **Alt+F** (or open the module's settings menu) to open the tracker. It does not open by itself.
3. Settings: pick the skills players may use to hide traces (system list, compendia, or drag & drop), thresholds, critical ranges, visibility.
3b. Add factions: active population, faction die, trace modifier, SL threshold, colour.
4. Open a faction (click its name): Collision, Story event, Manual adjustment, Resolve traces, Journal.
5. In journals, `@%slug-heat@` shows the faction's attention (GM: exact value; players: only what you share).

## Rules in short

- Two scales: Scrutiny (0–100, trouble raises it) and Reputation (−100…100, trouble lowers it).
- Collision: `ΔA = 50 / N × (D + L)`; attention is clamped to 0–100.
- No trace attempt: `M(A) × K` (default K = 1.25).
- Trace check: every active player with a character rolls an allowed skill. Group SL = sum. Success when group SL >= threshold (default 0, so +0 succeeds).
- Players who have not rolled when you confirm count as **SL 0** (listed in the review). You may type a value for anyone; every edit is logged.
- Failure adds the table penalty (7 bands, 1–12).
- Critical failure (option): fails the check and doubles the penalty (option), **unless** a group member has a critical success or group SL ≥ the bonus threshold — then it is neutralised and the check is judged normally. WFRP / Imperium Maledictum take crits from the system; other systems use the die ranges in the settings (`19,20`, `18-20`).
- Group SL ≥ bonus threshold: bonus (reduce / reset / custom).
- Full rules: `docs/LOGIC_SPEC_RU.md` (the 0.3.0 section at the end wins), tests: `docs/TEST_PLAN_RU.md`.

## Data and multi-GM

- Changes are recorded per faction in a GM-only log journal ("Open log") and, optionally, in a GM chat whisper. The module keeps no history of its own.
- Data lives in a GM-only private journal (`flags.faction-attention-tracker.store`, schema 3). Older data is migrated on load; a raw backup of the old form is kept in the journal flags.
- Only the **active GM** writes. An Assistant GM counts as a second GM: if one is active instead of you, your window is read-only and refreshes by itself.
- Unreadable data or a newer schema: red banner, read-only, **Export raw data**. Nothing is ever saved over it.
- JSON export/import (Replace exports the current state first; Merge adds missing factions).

## Known limits

- Built from sources and tested with Foundry stubs in Chromium plus Node unit tests. **Not run in a live Foundry world.** Still to verify live: real WFRP 4e/5e rolls, whispers/socket between clients, two GMs at once, `CONFIG.TextEditor.enrichers` and `foundry.applications.instances` in v14, appearance of the windows.
- Client-side module: forged chat messages cannot be fully excluded. Tokens, author/actor checks and roll-message author checks stop simple spoofing; a result without a verifiable roll is accepted but marked "not verified".
- Imperium Maledictum adapter written from the system source (Nov 2026), not run live. No Faction Graph / Simple Quest integration.

## Install through Foundry

Use this Manifest URL in Foundry's **Install Module** dialog:

https://github.com/woopseg/Faction-Attention-Tracker/releases/download/v0.4.0/module.json
