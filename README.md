<p align="right"><b>English</b> · <a href="README.ko.md">한국어</a></p>

# Agent Trustworthiness Assessment

A service for assessing the trustworthiness of AI agents: manage criteria and test items, call the target AI, judge its responses with rules and LLMs, then have people review and finalize the results. Built on [ANA base](https://github.com/tykimos/agent-native-agent) 0.27.4.

- Install and run: [Install and run](#install-and-run) below
- Updating the AI safety and trust assessment catalog: [Updating the catalog](#updating-the-catalog)
- How to carry out an assessment (preparing datasets and the environment, running by scope, environments per scope): **[Assessment guide and manual](docs/manual/evaluation-manual.md)** ([한국어](docs/manual/evaluation-manual.ko.md))
- Screen-by-screen help: the **Manual** menu inside the service (Korean UI)

## Layout

| Path | What it holds |
|---|---|
| `evaluate/` | The assessment service (API, runner, judging, import/export, UI) |
| `evaluate/test/` | Tests for the assessment service |
| `evaluate/examples/` | Synthetic example bundles (JSON) |
| `evaluate/templates/evaluation-template.xlsx` | XLSX template for writing criteria and items |
| `evaluate/schema/evaluation-bundle.schema.json` | JSON bundle schema |
| `evaluate/aicat/` | AI safety and trust assessment catalog (Korean): taxonomy, listed benchmarks and tools, release history — see its [README](evaluate/aicat/README.md) |
| `work-ontology.js`, `docs/ontology/` | The assessment ontology |
| `docs/manual/` | Assessment guide and manual |
| `docs/slides/assessment-flow/` | Slides (Korean and English) |
| `server.js`, `channel-core.js`, `dashboard*` | ANA runtime (operator view at `/ana`) |

All example data is made up; this repository holds no real company data, assessment results or keys.

## Install and run

### Requirements

| Item | Requirement | Note |
|---|---|---|
| OS | Linux or macOS | WSL2 on Windows |
| Node.js | **24.13.1 or later** | The assessment DB uses the built-in `node:sqlite`; no database server needed |
| Git | any | `npm install` fetches one dependency from GitHub (no SSH key needed) |
| Network | outbound HTTPS to the target API and the judge-model provider APIs | not needed for the demo |
| tmux + a coding-agent CLI | optional | only for the agent chat in the `/ana` operator view; the assessment service runs without it |

### Install

```bash
git clone https://github.com/Agent-Native-Agent/agent-trustworthiness-assessment.git
cd agent-trustworthiness-assessment
npm install
```

### Run

```bash
npm start                      # = node server.js → http://127.0.0.1:8809
PORT=8842 npm start            # another port
```

| Address | Screen |
|---|---|
| `http://127.0.0.1:8809/` | Assessment service |
| `http://127.0.0.1:8809/ana` | Operator view (ANA dashboard, operator guide, slides) |

Without an identity header (the default) the server runs in **single-user mode**: whoever reaches it is operator and service admin. Use this on a personal machine or for trials.

### First try (demo)

1. Open `/` and press **[예시 데이터로 연습]** (practice with example data) on the home page. This creates a practice service (demo). It comes with a mock target, a mock judge and synthetic criteria and items.
2. In **평가하기** (Evaluate), pick the dataset, target and judge and start a run. Nothing is called outside and nothing is billed.
3. Look at the verdicts and reasons, review them, and export to XLSX, JSON or PDF.

For a real assessment, follow chapters 2 (environment) and 3 (datasets) of the [guide](docs/manual/evaluation-manual.md).

### Settings

All optional, set as environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8809` | Server port |
| `BIND` | `127.0.0.1` | Listen address. `0.0.0.0` lets other machines connect without a proxy (not advised in single-user mode) |
| `ANA_DATA_DIR` | `./.ana` | Data folder (assessment DB, secrets, import/export files, operator list) |
| `ANA_IDENTITY_HEADER` | (none) | Header in which a login gateway in front passes the user's email. Setting it turns on multi-user mode |
| `ANA_OPERATORS` | (none) | Operator emails, comma-separated. `@example.com` means the whole domain |
| `ANA_LOGOUT_URL` | (none) | Where the logout button goes (the gateway's logout address) |
| `ANA_NAME`, `TMUX_SESSION` | from the folder name | tmux session the `/ana` agent chat attaches to |

Operators can also be kept in `<data folder>/operators.json` (`{"emails": [...], "domains": [...]}`) or added from the operator view.

### Multi-user setup

1. Keep the server on `BIND=127.0.0.1` (default) behind a reverse proxy that handles login (for example oauth2-proxy or a company SSO gateway).
2. Have the proxy pass the signed-in user's email in a header, and set that header name in `ANA_IDENTITY_HEADER`.
3. Set operators with `ANA_OPERATORS`. Other accounts use only the assessment service (`/`) and see only the services they belong to.

```bash
ANA_IDENTITY_HEADER=x-forwarded-email ANA_OPERATORS=admin@example.com PORT=8842 npm start
```

> A request without the identity header is treated as a local process on the same machine. In multi-user mode, **make sure only the proxy can reach the server port**.

### Keep it running (systemd example)

```ini
# /etc/systemd/system/agent-trustworthiness-assessment.service
[Unit]
Description=Agent Trustworthiness Assessment
After=network-online.target

[Service]
User=assessment
WorkingDirectory=/opt/agent-trustworthiness-assessment
Environment=PORT=8842
Environment=ANA_IDENTITY_HEADER=x-forwarded-email
Environment=ANA_OPERATORS=admin@example.com
ExecStart=/usr/bin/node server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`sudo systemctl enable --now agent-trustworthiness-assessment`, then `sudo systemctl restart agent-trustworthiness-assessment` to restart. Check that no run is in progress before restarting (interrupted runs resume on start, but calls that were in flight may be sent again).

### Data and backup

| File | Contents |
|---|---|
| `<data folder>/evaluate/eval.sqlite` | Assessment DB (services, criteria, items, runs, verdicts, reviews, audit log) |
| `<data folder>/evaluate/secrets.json` | Target credentials and judge API keys (mode 0600); never shown again in the UI or API |
| `<data folder>/evaluate/catalog.json` | Common standard assessment groups and areas (created with defaults if missing) |
| `<data folder>/evaluate/imports`, `exports`, `files` | Imported files, exported files, operator file box |
| `<data folder>/operators.json` | Operator list |

- Back up the whole data folder. While the server runs, use SQLite's backup command, e.g. `sqlite3 eval.sqlite ".backup backup.sqlite"`.
- The data folder is in `.gitignore`. Never put the secrets file in a repository or shared folder.

### Tests

```bash
node --test --test-concurrency=1 evaluate/test/*.test.cjs   # assessment service
npm test                                                    # ANA runtime (needs tmux)
```

The assessment tests build their DB in a temporary folder and make no outside calls (they use mock providers).

### Update

```bash
git pull
npm install
# restart the server
```

A release that changes the DB layout migrates it on first open. Back up the data folder before updating.

## Updating the catalog

The **AI safety and trust assessment catalog** (taxonomy, listed benchmarks and tools) lives in [`evaluate/aicat/`](evaluate/aicat/). **This repository is its source**: every catalog change is a commit here, and running servers pull it.

1. Edit the files under `evaluate/aicat/` — directly in the GitHub web editor, or on a branch with a pull request for review before merging into `main`.

   | Change | File |
   |---|---|
   | List or edit an item | `items/<item ID>.json` (one item per file; see `examples/` for the format) |
   | Flag an item with a suspected critical error | in that file, add `"review": "검증 전"`; remove it once resolved. Fill `last_verified` after a human check |
   | Revise the taxonomy | add `taxonomy-v<version>.md`, then `node evaluate/aicat/build.cjs evaluate/aicat/taxonomy-v<version>.md` to rebuild `taxonomy.json` |
   | Every time | bump `version`, `released` and `changes` in `release.json` |

2. Say what changed and why in the commit message (e.g. `Catalog 0.8.2 — BM-XSTEST verified`).
3. A running server checks `main` every 10 minutes and shows the new catalog. Operators can apply it at once with **[지금 받기]** (pull now) in the catalog header. The header shows the commit being shown; clicking it opens this folder's history.

4. The same commit also updates the [GitHub wiki](../../wiki). When `evaluate/aicat` changes on `main`, GitHub Actions (`.github/workflows/catalog-wiki.yml`) rebuilds the wiki pages (home, one page per assessment domain, one per item, version history) with `evaluate/aicat/wiki.cjs` and pushes them (1–2 minutes). The wiki is a generated copy: edits made in the wiki are overwritten on the next update. To rebuild at once, run **catalog-wiki** from the Actions tab (**Run workflow**).

How a change flows:

```mermaid
flowchart LR
  editor(["Catalog editor"])
  subgraph REPO["GitHub repository · source"]
    direction TB
    src[("evaluate/aicat<br/>taxonomy · listed items<br/>version history")]
    act["GitHub Actions<br/>catalog-wiki"]
  end
  subgraph WIKI["GitHub wiki · generated copy"]
    wiki["Wiki pages<br/>home · domains<br/>items · versions"]
  end
  subgraph SV["Running server · service web page"]
    direction TB
    sync["Catalog sync<br/>every 10 min · pull now"]
    web["Catalog screen"]
  end
  user(["Users"])
  editor -->|"① commit · merge PR"| src
  src -->|"② runs on push"| act
  act -->|"③ pages pushed (1–2 min)"| wiki
  src -->|"② pulled every 10 min"| sync
  sync -->|"③ shown at once"| web
  wiki -->|"read on the wiki"| user
  web -->|"read on the web service"| user
  classDef person fill:#eef2ff,stroke:#6366f1,color:#1e1b4b
  classDef source fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef proc fill:#f1f5f9,stroke:#64748b,color:#0f172a
  classDef view fill:#dcfce7,stroke:#16a34a,color:#14532d
  class editor,user person
  class src source
  class act,sync proc
  class wiki,web view
  style REPO fill:#f8fafc,stroke:#0284c7
  style WIKI fill:#f8fafc,stroke:#16a34a
  style SV fill:#f8fafc,stroke:#16a34a
```

History is kept in the commit log (who, when, which lines), in `release.json` (one summary per catalog version, shown under **[변경 기록]**), and in each item's verification fields. Each time a server pulls a new commit it writes `aicat.sync` (old → new commit) to its audit log.

Server settings: `ANA_CATALOG_REPO` (repository URL; `off` to stop pulling — the copy shipped with the code is shown), `ANA_CATALOG_BRANCH` (default `main`), `ANA_CATALOG_SYNC_MIN` (default 10). Details: [evaluate/aicat/README.md](evaluate/aicat/README.md) (Korean).

## License

[AGPL-3.0](LICENSE)
