# Shekalim API Minimal Fix: Shortcuts and Proper Follow-Ups

This document records the minimal shortcuts taken to unbreak `/api/Shekalim/:page` across all 42 pages (`2a`–`22b`), along with how each shortcut and related Yerushalmi gap should be addressed properly.

## Background: Why Shekalim Was Broken

1. **Missing `precomputed/mishna_references/Shekalim.json`**: `TalmudApiRequestHandler.startingLinkGraph()` calls `mishnaReferencesForPage()`, which synchronously reads `precomputed/mishna_references/Shekalim.json` and threw `ENOENT` on every Shekalim request.
2. **Stale 2021 `refRewriting` table in `books.ts`**: Sefaria re-segmented `Jerusalem Talmud Shekalim` to the Guggenheimer edition (`lengths: [8, 32, 226]`), leaving the old segment numbers out of range. That caused 18 pages to crash in `getSpanningRef` (`spanningRef` was `undefined` because leading out-of-range slices were omitted from `spanningRefs`), 5 pages to return 0 segments, and the rest to return the wrong text.
3. **Spanning ref bugs for 3-level Yerushalmi refs in `api_request_handler.ts`**:
   - `getSpanningRef()` flattened each outer element (`innerList.flat()`), collapsing multiple halakhot within a chapter into a single spanning ref on cross-chapter pages (`13a` and `19a`), which misassigned segment refs and dropped/misattached commentaries.
   - `makeSubRef()` unconditionally appended `:1` when a ref lacked `-`, turning single-segment 3-part Yerushalmi refs (e.g. `1:2:5`, `1:4:1`, `8:4:4`) into invalid 4-part refs (`1:2:5:1`, `8:4:4:1`) and dropping all commentary links on those segments.

*(Item 3 was fixed directly rather than shortcut, since the proper fix in `getSpanningRef` and `TalmudApiRequestHandler.makeSubRef` was small and self-contained.)*

---

## Shortcuts Taken and How to Fix Them Properly

### 1. Dummy empty `precomputed/mishna_references/Shekalim.json`
- **Shortcut**: Created `precomputed/mishna_references/Shekalim.json` containing `{}` so `mishnaReferencesForPage()` succeeds without crashing.
- **Impact**: Shekalim pages do not synthesize `Referenced Mishna` commentary links from precomputed data (Sefaria's direct `Mishnah` links still work).
- **Proper fix**:
  1. Remove the `Shekalim` skip in `cache_all_api_requests.ts` and cache all 42 Shekalim pages into `cached_outputs`.
  2. Update `precomputed/sugyot.ts` (and the ref helpers `refs.ts` / `ref_expander.ts` it relies on) to handle 3-part Yerushalmi refs (`Jerusalem Talmud Shekalim C:H:S`), Yerushalmi `משנה:` / `הלכה:` headings (instead of Bavli `מתני'` / `גמ'`), and `1:1:1` as the tractate start (instead of `2a:1`).
  3. Run `precomputed/sugyot.ts` and `precomputed/segmentsPerPage.ts` to generate real files for `precomputed/mishna_references/Shekalim.json`, `precomputed/sugyot/Shekalim.json`, `precomputed/sugyot/pointers/Shekalim-pointers.json`, `precomputed/masechet_prakim/Shekalim.json`, and `precomputed/segmentsPerPage.json`.
  4. Independently, consider making `mishnaReferencesForPage()` in `precomputed.ts` catch missing files and default to `{}` (matching `getSugyaSpanningRef()` and `chavrutaForAmud()`).

### 2. Hardcoded `refRewriting` table in `books.ts`
- **Shortcut**: Copied the 42-entry `alt_structs["Daf Yomi"]` mapping (`2a`–`22b`) from Sefaria's `/api/v2/raw/index/Jerusalem_Talmud_Shekalim` into `books.ts` (with `:` converted to `.`).
- **Impact**: Works cleanly against Sefaria's current Guggenheimer segmentation, but could drift again if Sefaria ever re-segments `Jerusalem Talmud Shekalim`. Note also that Sefaria's `Daf Yomi` alt-struct overlaps boundary segments across consecutive amudim (for example, `1:1:5` is both the last segment of `2a` and the first segment of `2b`).
- **Proper fix**:
  - Add a maintenance script to refresh/verify `YerushalmiMasechet.refRewriting` from Sefaria's `/api/v2/raw/index/Jerusalem_Talmud_Shekalim` (`alt_structs["Daf Yomi"]`), or resolve the `Daf Yomi` alt-struct mapping dynamically/at build time.
  - Decide whether boundary-segment overlap across adjacent amudim should be preserved (matching Sefaria's Daf Yomi pages) or deduplicated in the UI when viewing multi-page ranges.

### 3. Skipping `Steinsaltz In-Depth` requests for `YerushalmiMasechet`
- **Shortcut**: `TalmudApiRequestHandler.extraPromises()` returns `[Promise.resolve(IGNORE_STEINSALTZ)]` for `YerushalmiMasechet` instead of querying `api.steinsaltz.dev`. (Sefaria's regular `Steinsaltz` commentary is still fetched via `/api/links/` and attached to every segment.)
- **Why**: `api.steinsaltz.dev` uses a different segmentation for Shekalim than Sefaria's Guggenheimer edition; every single one of the 42 pages failed `addSteinsaltzData()` with `Unequal segment length`, wasting a network round-trip, logging errors on every request, and risking misaligned notes if counts ever happened to match.
- **Proper fix**: Align `Steinsaltz In-Depth` notes to Sefaria's Guggenheimer segments using text matching (similar to how `precomputed/chavruta` aligns Chavruta commentary), or precompute the alignment offline rather than assuming 1-to-1 segment-index parity.

### 4. Unit tests instead of full recorded golden snapshots
- **Shortcut**: Added fast, in-memory unit tests in `__tests__/shekalim_api.test.ts` covering standard pages, single-segment spanning refs, 3D cross-chapter spanning refs, and `22b` + Hadran, rather than re-enabling the commented-out `Shekalim` entries in `__tests__/api_request_handler_base.ts` and recording full Sefaria golden snapshots under `test_data/api_request_handler/`.
- **Proper fix**: Uncomment `Shekalim` `2a`, `3a`, `7b` in `__tests__/api_request_handler_base.ts` (and consider adding `3b`, `13a`, `19a`, `22b`), run `__tests__/api_request_handler_runner.ts --title Shekalim` and `__tests__/api_request_handler_tests_generator.ts`, and commit `__tests__/Shekalim.test.ts` plus its recorded `test_data/api_request_handler/` fixtures.

---

## Other Non-Blocking Shekalim / Yerushalmi Follow-Ups

- **Redundant `/bulktext/` re-fetching of main page segments**: In `AbstractApiRequestHandler.handleRequest()`, `addTextRequestRef` filters out main-page refs via `underlyingRefs.some(underlyingRef => requestRef.startsWith(underlyingRef))`. For Shekalim, `underlyingRefs` uses dotted range notation (`Jerusalem Talmud Shekalim 1.1.1-5`) while link graph keys use colon leaf refs (`Jerusalem Talmud Shekalim 1:1:1`), so the check never matches and the page's own segments are re-fetched via `/bulktext/`. Fixing this will reduce Shekalim API latency and Sefaria load.
- **Additional Yerushalmi commentaries**: `Korban HaEdah`, `Penei Moshe`, and `Steinsaltz` already render. Sefaria also links `Sirilio`, `Ohr LaYesharim`, `Sheyarei Korban`, and `Sha'arei Torat Eretz Yisrael` on Shekalim — consider adding them to `commentaries.ts`.
- **Internal links and Mesorat Hashas for Yerushalmi**: `books.byCanonicalName` indexes Shekalim as `"Shekalim"`, whereas Sefaria links use `"Jerusalem Talmud Shekalim C:H:S"`, so `internalLinkableRef()` and `getSugyaSpanningRef()` do not resolve Yerushalmi cross-references to internal `talmud.page` links or expanded sugyot.
- **Guggenheimer HTML overlay tags**: Sefaria's Guggenheimer Hebrew text contains empty `<i data-overlay="Vilna Pages" ...></i>` and `<i data-overlay="Venice Columns" ...></i>` tags; consider stripping them or rendering them intentionally in `source_formatting/`.
- **Other scripts skipping Shekalim**: `cache_all_api_requests.ts`, `dupe_comments.ts`, `precomputed/sugyot.ts`, and `precomputed/segmentsPerPage.ts` still explicitly skip `Shekalim`, and `precomputed/chavruta/` has no `Shekalim.json`.
