# SuperQA Bug Hunter Recipes (AI-Executable, Zero Extra Binaries)

Load ONLY the single recipe you need (via `vibe_toolkit({ action: "recipes", category: "<id>" })`) to keep token burn ultra-low.

## sfdipot
*From James Bach's Heuristic Test Strategy Model — best for zero-BRD exploratory hunting:*
1. **Structure:** inspect page sections, nav links, tabs, modals, hidden states, and empty/error boundaries.
2. **Function:** happy path + inverse (add/remove, login/logout, create/cancel, enable/disable).
3. **Data:** pull `vibe_toolkit({ action: "payloads" })`; test empty, boundary, Unicode, precision (`0.1+0.2`), dirty paste, and `2025-02-29`.
4. **Interfaces:** console errors, network status/JSON schema, URL query params, deep links, copy/paste, keyboard shortcuts.
5. **Platform:** resize `1280×800` → `768×1024` → `375×812`; check touch targets, font fallback, and Back/Forward/Reload.
6. **Operations:** realistic multi-step user journeys (interrupted flow, tab switch, returning after error, fast clicking).
7. **Time:** double-submit races, slow response / stuck spinner, stale error banners, leap-day / timezone rollover, session expiry.

## visual
*From Applitools / Midscene — run against saved check screenshots when your model supports vision:*
1. Check **overlap / clipping**: text cut off, buttons pushed outside viewport, sticky header covering focused input.
2. Check **alignment / spacing**: broken grids, stretched/squashed images, inconsistent row heights, horizontal scrollbar at `375×812`.
3. Check **readability**: low-contrast text, tiny font, invisible focus ring, truncated currency/numbers.
4. Check **visual state**: broken `<img>` icon, blank skeleton stuck forever, stale error border after field is fixed.
5. Log confirmed visual bugs with `vibe_report_bug` (`category: "ui"`, `severity: "minor" | "major"`). Never add cosmetic tweaks to regression.

## mutation
*From Stryker mutation testing — verify generated `.spec.ts` assertions actually catch bugs:*
1. Read every `expect(...)` in the generated spec — reject weak checks (`expect(true).toBeTruthy()`, checking only URL without page state, checking element exists without value/text).
2. Ask: *"If the app returned the wrong total, wrong error message, or empty list, would this test FAIL?"*
3. Strengthen assertions against exact business outcomes (text, count, numeric value, disabled state, API status) before calling `vibe_run_script`.
4. Tag critical-path smoke checks (`@synthetic` — Checkly style) so fast deploy monitors can run just P0 paths.

## chaos
*From marmelab/gremlins.js — dev/staging ONLY (hard-blocked on prod):*
1. List safe non-destructive controls (tabs, filters, sort, expanders, modals). **SKIP** all `dangerWords` & Logout.
2. Double-click a safe control rapidly via two back-to-back `vibe_click` calls → verify no duplicate item or crash.
3. Open a modal/menu and hit `vibe_press_key("Escape")` 3× rapidly → verify no leaked overlay or frozen scroll.
4. Resize `1280×800` → `375×812` → `1280×800` via `vibe_resize` → verify no layout breakage.
5. Run `vibe_deep_scan` immediately after → report any newly triggered console/4xx/5xx/N+1 errors.

## api_contract
*From Schemathesis + Pact — consumer/provider contract & edge checks (dev/staging only):*
1. Call `vibe_toolkit({ action: "api_fuzz", method, path, params, env })` to generate the edge cases.
2. Watch for: HTTP `200` with `{ error: ... }`, missing required fields, wrong JSON types (`"123"` vs `123`), `null` where string/array expected, unpaginated massive responses.
3. Check auth failures: missing/bad token must return `401`/`403` without stack traces or internal field leaks.
4. Diff key fields between `dev` and `staging` when both exist — flag renamed/dropped fields as breaking contract bugs.

## shrink
*From dubzzz/fast-check — find the minimal exact bug trigger:*
1. When an input fails (e.g., 1024-char string or `99999`), call `vibe_toolkit({ action: "shrink", kind, failingValue, passingValue })`.
2. Test candidates shortest-first until you find the smallest value that still fails (e.g., `256` fails, `255` passes -> exact `VARCHAR(255)` bug!).
3. Report the **minimal** trigger in `vibe_report_bug` so developers reproduce and fix it in seconds.

## dast_passive
*From OWASP ZAP + WSTG — passive, non-destructive security hygiene (safe on dev/staging/prod):*
1. Run `vibe_toolkit({ action: "sec_scan", url, env })` for CSP, HSTS, clickjacking, `nosniff`, CORS reflection, cookie flags, and stack leaks.
2. Inspect forms: password/PIN fields must be masked (not plain text), no secret values in URL query strings, no internal stack traces in errors.
3. Check redirect params (`?next=`, `?redirect=`, `?returnUrl=`): note whether untrusted external URLs are accepted without validation (do not navigate off-origin).
4. Verify state-changing forms (if visible in snapshot/network) aren't using GET requests or exposing secrets in console logs.
5. Note auth/session hygiene: after logout, pressing Back must not reveal protected account data.
