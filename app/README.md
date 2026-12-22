# SuperQA v0.3 — MCP-First Multi-Tool Bug Hunter & QA Automation

SuperQA is an **MCP-first** QA platform that reuses existing official and ecosystem MCP servers across **Web, Mobile, Performance, Database, and API** — all behind one unified safety guard, secret masking (`{{secret:NAME}}`), hard **Bug vs Regression** separation, and an embedded MCP App UI (`ui://superqa/app.html`).

## Available Driver Options (`superqa.config.json`)

Every layer keeps multiple options configurable so you can switch or combine drivers with lazy/profile loading (`driver` param on `vibe_start`):

| Layer | Driver ID | MCP Server | License | Default |
|---|---|---|---|---|
| **Web** | `playwright` | `@playwright/mcp` | Apache-2.0 (free) | ✅ default |
| **Web** | `selenium` | `@selenium/mcp` (`SeleniumHQ/mcp`) | Apache-2.0 (free) | opt-in |
| **Web diagnostics** | `devtools` | `chrome-devtools-mcp` | Apache-2.0 (free) | opt-in |
| **Mobile** | `appium` | `appium-mcp` (`appium/appium-mcp`) | Apache-2.0 (free) | ✅ default |
| **Mobile** | `mobilewright` | `@mobilenext/mobile-mcp` / `@mobilewright/mcp` | Apache-2.0 (free) | opt-in |
| **Performance** | `jmeter` | `QAInsights/jmeter-mcp-server` / `chandanvars/jmeter-mcp-server` | Apache-2.0 (free) | ✅ default |
| **Performance** | `k6` | `grafana/mcp-k6` / `QAInsights/k6-mcp-server` | AGPL-3.0 (free locally; Cloud k6 optional paid) | ✅ option |
| **Database** | `dbhub` | `@bytebase/dbhub` (Postgres, MySQL, MSSQL, SQLite, ClickHouse) | MIT (free) | ✅ default |
| **Database** | `db_readonly` | `mcp-db-read-only` / `dblens-mcp` (SQL + MongoDB, Redis, ES) | MIT (free) | opt-in |
| **API** | `bruno` | `@usebruno/mcp` (alts: Postman MCP, OpenAPI MCP) | MIT (free) | opt-in |

> **Security & ecosystem notes:**
> - Never use archived `@modelcontextprotocol/server-postgres` (vulnerable to `COMMIT;` read-only escape). Always use a DB-level `SELECT`-only role alongside SuperQA's AST/single-statement validator.
> - `Blazemeter/jmeter-mcp-plugin` and `grafana/xk6-mcp` load-test MCP servers *themselves* — they are not AI test-generation drivers.

## Quick Commands (run in `app/`)

```bash
npm run setup       # install + build MCP App + run doctor
npm run build:app   # bundles self-contained MCP App -> mcp-app/dist/app.html
npm run verify      # runs zero-token core, guard, hygiene & driver tests
npm run doctor      # checks Node, Playwright, MCP App, and all driver readiness
npm run login -- prompt https://staging.example.com PASSWORD
npm run selftest    # end-to-end mock-AI check against the demo shop
npm start           # optional standalone web UI for API-key mode
```

## Share With Your Team (Install & Plugin)

**1. Pack once (on your machine):**
```bash
cd app
npm pack   # creates superqa-0.3.0.tgz (no secrets, runs, or caches)
```

**2. Install (on a colleague's machine, Node.js ≥ 20.12):**
```bash
npm install -g ./superqa-0.3.0.tgz
superqa-mcp --doctor        # verify setup
superqa-mcp --init-plugin   # optional: installs global Antigravity plugin
```

**3. Connect in any MCP client (Claude Code, Cursor, etc.):**
```json
{
  "mcpServers": {
    "superqa": {
      "command": "superqa-mcp"
    }
  }
}
```

When installed globally (or when `SUPERQA_HOME` is set), SuperQA keeps user data (`superqa.config.json`, `.env`, `logins.json`, `runs/`, `testcases/`) in `~/.superqa/` so upgrades never wipe local state.

## MCP-First Mode (Antigravity / Claude Code / Grok Build / Cursor)

- No standalone HTTP server on port `4317` and no `vibe_next_task` polling loop.
- Key tools: `vibe_list_drivers`, `vibe_get_context`, `vibe_start` (supports `driver`/`profile`, `module`, `brd`), `vibe_record_check`, `vibe_report_bug`, `vibe_suggest_test_case`, `vibe_finish`, `vibe_open_report`, `vibe_open_cases`, `vibe_list_cases`, `vibe_upsert_case`, `vibe_list_bugs`, `vibe_update_bug`, `vibe_promote_bug`, `vibe_save_run_results`, `vibe_run_script`.
- **Hard Bug vs Regression separation:** minor/cosmetic/copy tweaks stay in `bugs[]` and only move to `cases[]` on an explicit *Promote to regression* action.
- **Honest healing:** `vibe_run_script` classifies failures (`locator_or_timing` vs `assertion_failure` / `sla_failure` / `data_mismatch`). Only locators/waits may be healed; assertions, SLA thresholds, and DB expectations are never weakened.
