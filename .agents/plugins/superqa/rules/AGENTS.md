# SuperQA Workspace Plugin Rules (v0.4 — Lean Low-Token Bug Hunter)

SuperQA is available as an **MCP-first multi-tool QA platform** via `superqa` (`vibe_*` tools) + the embedded MCP App (`ui://superqa/app.html`).

- **Bug Hunter modes (Progressive Stability Gate — no `max` on brittle apps!):**
  - **"Bug Hunter low on `<url>`"** → `vibe_start({ url, goal, mode: "low" })` (early-stage/brittle apps, fast PR check, minimal tokens).
  - **"Bug Hunter high on `<url>`"** → `vibe_start({ url, goal, mode: "high" })` (stable apps, full adversarial charter + `axe-core` + targeted payloads + short chaos burst).
  - **"Bug Hunter max on `<url>`"** → `vibe_start({ url, goal, mode: "max" })` (exhaustive pre-release pass — use **only** after `high` is green!).
  - **"Turn on Bug Hunter on `<url>`"** → omit `mode` (or pass `"auto"`): automatically chooses **`low`** on new/untested/brittle apps and **`high`** once clean.
- **Built-in zero-bloat skills:** Use `vibe_toolkit({ action: "payloads" | "shrink" | "sec_scan" | "a11y" | "chaos" | "api_fuzz" | "lint" | "recipes", ... })`. Load **only one** recipe (`sfdipot`, `visual`, `mutation`, `chaos`, `api_contract`, `shrink`, `dast_passive`) on demand to keep tokens minimal.
- **Library & runs:** Use `vibe_manage({ action: "context" | "list_cases" | "get_case" | "upsert_case" | "remove_case" | "list_bugs" | "log_bug" | "update_bug" | "promote_bug" | "save_run_results" | "list_runs" | "get_run", ... })`.
- **Multi-tool drivers:** Use `vibe_list_drivers` and pass `driver` (e.g. `playwright`, `selenium`, `devtools`, `web+db`, `appium`, `mobilewright`, `maestro`, `jmeter`, `k6`, `dbhub`, `db_readonly`, `bruno`, `schemathesis`, `nuclei`).
- **Hard Bug vs Regression separation:** Log every defect (`blocker`→`cosmetic`, `confirmed`/`suspected`) with `vibe_report_bug`. Suggest only reusable `smoke`/`regression`/`edge` cases with `vibe_suggest_test_case`. Never auto-promote a bug.
- **Always finish:** Call `vibe_finish` to compute **Rigor Score**, **Stability Gate (`HOLD_AT_LOW` / `READY_FOR_HIGH` / `READY_FOR_MAX` / `BAILOUT_UNSTABLE`)**, and render the interactive Bug Hunter Report.
- **Honest healing & safety:** `vibe_run_script` heals locators/waits only (never weakens assertions/SLAs/DB expectations). Never bypass SuperQA during an active run with raw Playwright, Appium, DB, or browser tools.
