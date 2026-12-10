<p align="center">
  <img src="public/brand/wattson-logo.png" alt="Wattson AI logo" width="96">
</p>

<h1 align="center">WATTSON AI</h1>

<p align="center"><b>Intelligent Building Energy Management Platform</b><br>
SOCAR Energy &amp; AI Hackathon</p>

<p align="center"><a href="https://wattsonai.vercel.app"><b>Live demo: wattsonai.vercel.app</b></a></p>

---

## Overview

Wattson AI turns a year of hourly building-meter data into evidence-backed findings about wasted electricity, the money it cost,
and what a building operator can do about it. Upload an hourly dataset (Excel or CSV). The platform then:

1. learns the building's expected normal consumption from its own data (weather, occupancy, calendar),
2. detects periods of excess consumption and explains each one with measurable evidence,
3. estimates recoverable energy and money with a single, central electricity tariff,
4. replays every finding in a 3D digital twin (**Wattson Live**) at its real date and hour,
5. notifies the operator by e-mail (**Wattson Alert**), and
6. answers questions in Azerbaijani through a local language model (**Qənaətçi**, Qwen3 30B via Ollama).

Every number (kWh, dates, money) is computed by deterministic Python code. The language model only explains facts that the engine
supplies, and its answers are checked automatically for invented numbers and evidence IDs.

## Problem

Office buildings often waste a large share of their electricity in ways a monthly bill does not show: HVAC that stays in
occupied mode over weekends and holidays, cooling setpoints that are too low, heating and cooling running at the same time in
spring, equipment slowly losing efficiency. The data to find these problems already exists in hourly meter readings. Turning it
into reliable, explainable findings needs a baseline that accounts for weather, occupancy and the calendar.

## Solution

| Module | What it does |
|---|---|
| **Wattson Brain** | Main analytical model: data validation, a learned hourly baseline, multi-method anomaly detection, the official ≤ 25-row findings table, savings scenarios and a short-term (≤ 14-day) forecast |
| **Mühəndislik analizi** | An independent engineering model (change-point temperature model + per-person reference) with its own findings, used as a cross-check. It is never merged with Wattson Brain |
| **Wattson Live** | A 3D digital twin of a 12-storey office building: historical replay of the measured data, "what-if" control simulation, room reservations and device-level virtual controls |
| **Wattson Explore** | A walk-through of the campus, lobby, lifts and offices, with doors, light switches and thermostats you can use |
| **Wattson Alert** | A notification centre plus Gmail e-mail alerts with deep links into Wattson Live |
| **Qənaətçi** | A local AI assistant (Qwen3 30B through Ollama) that answers from the analysis' own numbers |

### Key innovations

* **No data leaves the machine.** Analytics and the language model run locally. There are no paid APIs.
* **Two independent methodologies.** Wattson Brain and the engineering analysis are calculated separately, and their findings
  are compared but never forced to agree.
* **Causal replay.** Wattson Live shows *when* each finding could first have been detected using only past data, not only when it
  started.
* **One kWh, one owner.** Savings, monthly tables and exports use explicit allocation ledgers, so no energy is counted twice.

## Architecture

```
                         ┌───────────────────────────── Windows PC (CPU only) ──────────────────────────────┐
Browser ── HTTPS ──► Vercel (static React build)                                                            │
   │                    │  /api/* rewrite                                                                   │
   │                    ▼                                                                                   │
   │           Cloudflare Quick Tunnel ──► FastAPI demo backend 127.0.0.1:8001 ──► pandas / scikit-learn     │
   │                                         │  per-visitor workspaces (public-demo/sessions/<id>)           │
   │                                         ├──► Ollama 127.0.0.1:11434 (qwen3:30b) — never exposed         │
   │                                         └──► Gmail SMTP (smtp.gmail.com:587, STARTTLS)                 │
   └── local use: Vite preview 127.0.0.1:4173 ──► FastAPI 127.0.0.1:8000 (private workspace)                 │
                         └──────────────────────────────────────────────────────────────────────────────────┘
```

* **Frontend:** React 19, TypeScript, Vite, Tailwind CSS 4, Three.js / React Three Fiber (`src/`).
* **Backend:** Python 3.13, FastAPI, pandas, NumPy, scikit-learn, openpyxl (`backend/energenius/`).
* **AI:** Ollama with `qwen3:30b` (Q4_K_M). The model is a pre-trained open-weight model by the Qwen team. We did **not** train it.
  Our code is the grounding, prompt, guard and streaming integration (`backend/energenius/ai/`).
* **Public demo:** Vercel serves the static build and rewrites `/api/*` to a Cloudflare Quick Tunnel that points at the demo
  backend on the operator's PC (`start-demo.ps1`). The demo backend has isolated data and output folders. Visitors get anonymous,
  isolated workspaces without a login.

## Analytical methodology (Wattson Brain)

Full details, validation results and limitations are in [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md).

* **Ingestion:** automatic header detection, Azerbaijani/English column mapping, chronological sorting, gap and duplicate handling,
  and a quality report. Missing values are never silently invented.
* **Baseline (contamination-robust):** the median of three models (HistGradientBoosting with L1 loss, a Huber regression on
  degree days, and a contextual workday × hour × temperature profile). It starts from a low-quantile fit and repeatedly excludes
  detected waste segments. It is validated with chronological cross-validation.
* **Detection:** residual-based segments per official daypart, with nearest-neighbour comparison against similar hours and
  Isolation Forest as an auxiliary signal only. Findings are ranked and limited to the 25 rows of the official table.
* **Savings:** recoverable share per intervention type, without double counting between overlapping findings.
* **Forecast:** calendar-profile models chosen by rolling-origin backtesting (no look-ahead).

## Independent engineering analysis

`backend/energenius/engineering/` adapts the supplied reference implementation `israf_qenaet.py` as a separate methodology.

* **Theoretical consumption** = temperature-dependent base load B(T) + occupancy × per-person reference r(hour, T).
  B(T) and r(T) are 5-parameter change-point models (ASHRAE Guideline 14 style). The per-person reference is fitted first at the
  25 % quantile ("bare minimum") and then at the median of clean days (6 iterations).
* **Detection:** per daypart, with 3/5/7-day windows at 2.0/1.5/1.25 σ, at least 3 days (2 on non-working days), at least 5 %
  relative excess, and at least 0.02 % of annual consumption.
* **Non-working-day episodes** (method version 1.1.0):
  * daily excess = Σ actual − Σ theoretical over the day's non-working hours. Following the dataset calendar, the 23:00 hour
    belongs to the next day.
  * Only complete 24-hour days are used for the statistics. The ordinary level is the median daily excess. The noise is
    σ = 1.4826 · MAD(day-to-day differences) / √2.
  * An episode starts at ≥ 3σ above the ordinary level and extends while ≥ 2σ. It needs at least 2 consecutive observations in
    the ordered non-working-day sequence; working days between weekends are not part of the sequence.
  * The episode owns only the energy above the ordinary level. The year-round finding (ENG-01) keeps the rest. The identity
    ENG-01 + Σ episodes = total non-working-day excess is checked and shown on the page.
  * Cause hypothesis, in priority order: weekday holidays carry ≥ 40 % of the episode energy → *Bayram günləri BMS
    təqviminə daxil edilməyib*; mean outdoor temperature > 18 °C → cooling; < 12 °C → heating; otherwise a neutral hypothesis.
  * Recoverable share: 90 % (a scenario assumption, not a guaranteed saving).
* **Indicators:** occupant heat (73.3 W sensible + 58.6 W latent; shown only, because it is already inside the empirical
  reference); cooling COP 2.96 (EER 10.1); energy intensity compared with the CIBSE TM46 *electricity* benchmark.
* **Simplified reference outdoor airflow:** 2.5 L/s × mean occupancy (working days, 08:00–17:59, valid observations only)
  + 0.3 L/s·m² × gross floor area. For the 2025 reference dataset this is 2.5 × 1 120.4 + 0.3 × 18 600 ≈ **8 381 L/s**. It is a
  whole-building reference estimate, not proof of ASHRAE 62.1 compliance.
* **Audit of the supplied code:** the fixes are listed on the page and in the Excel export. They cover sorting before
  interpolation, missing occupancy, interpolated consumption, double counting, the 25-row cap, money rounding, empty regression
  subsets, the non-working-day boundary and the ventilation occupancy basis.

### Engineering references

| Reference | Used for |
|---|---|
| ASHRAE Handbook — Fundamentals (occupant heat gain table) | 73.3 W sensible + 58.6 W latent per person (moderately active office work) |
| ASHRAE 90.1 | Minimum air-cooled chiller efficiency, EER 10.1 Btu/Wh ≈ COP 2.96; office lighting power density |
| ASHRAE 62.1 (office, Table 6.2.2.1) | 2.5 L/s·person + 0.3 L/s·m² (simplified reference airflow) |
| ASHRAE Guideline 14 | Change-point regression baselines |
| CIBSE TM46 | Electricity benchmark for a general office (95 kWh/m²·year) |
| CIBSE Guide F, ECG 19 | Office equipment and energy-consumption plausibility checks |
| EN 16798-1, GOST 30494-2011 | Indoor comfort temperature ranges for recommendations |
| Tarif Şurası decision of 29.12.2024 | 12.5 qəpik/kWh default tariff |

Standard values are typical values from the cited documents. They are used as references and are kept separate from the
assumptions (see `engineering/references.py`). Copyrighted standards are not distributed with this repository.

## Energy and money

**money (AZN) = energy (kWh) × tariff (AZN/kWh).** The default is 12.5 qəpik/kWh (0.125 AZN/kWh), the non-household
"other" category (Tarif Şurası, 29.12.2024). It is a demonstration default. Check which tariff legally applies to the building
and period before quoting a figure. You can change it in **Tənzimləmələr → Elektrik tarifi**. A new tariff changes only money;
kWh values never change. Totals are summed from unrounded values and rounded half-up to two decimals.

## Wattson Live and Wattson Explore

* **A — Historical observation:** replay of the measured hourly data (weather, occupancy, working-day status, building load).
  Room-level distribution is modelled and labelled as a model.
* **B — Alternative control simulation:** the same historical conditions with hypothetical interventions (setpoints, lighting,
  ventilation, schedules). The measured data is never overwritten.
* **C — Demo simulation:** labelled synthetic scenarios, kept apart from measured results.
* Device registry with lighting, HVAC, ventilation, blinds, computers and plant equipment. Each virtual control changes the
  modelled load of the simulation run only and **never reaches a real BMS**.
* Deep links: `/live?finding=<id>`, `/live?at=YYYY-MM-DDTHH:MM`, `/live?alert=<token>`.

## Wattson Alert

Alert sources are never mixed: **Tarixi analiz nəticəsi** (a past dataset), **Simulyasiya xəbərdarlığı** (historical replay or
a synthetic scenario) and **Canlı monitorinq xəbərdarlığı** (real telemetry only; none is connected, so none is created).

* **After every completed analysis** (also for anonymous visitors of the public demo) the backend itself builds one
  consolidated summary e-mail from the validated official findings. Each finding includes its dates and hours, kWh, AZN,
  recoverable savings, cause hypothesis, recommended action, data source and a Wattson Live link. The browser cannot trigger,
  address or word this e-mail.
* **Limits:** one e-mail per analysis; the same dataset fingerprint once per 24 h; at most 2 per visitor workspace and 15 in
  total per 24 h; global caps per hour and per day; a cooldown per alert; a bounded serial delivery queue with 3 attempts.
  When an e-mail is suppressed, the reason is recorded, and the analysis is never blocked.
* **Administrator** (token in `.env.wattson`, entered once in the browser): changes settings, can switch to one e-mail per finding
  (at most 5 per analysis), and can send a test e-mail. A link that leads into a visitor's private analysis opens only for the
  administrator.
* Raw datasets and visitor information are never e-mailed. Historical findings are clearly labelled as historical, not as current
  events.

## Installation

### Hardware

| | Tested |
|---|---|
| OS | Windows 11 |
| CPU / RAM | Intel i7-13620H, 32 GB RAM, no discrete GPU |
| Disk | ~20 GB free for the language model, plus ~2 GB for dependencies |

The analytics run on any modern CPU. The language model needs ~19 GB of free RAM. On a CPU a grounded answer takes about 1–3
minutes. Without Ollama, the platform still works, and Qənaətçi returns clearly labelled deterministic summaries.

### Prerequisites

Python 3.13 (Anaconda tested), Node.js 22, and [Ollama](https://ollama.com/download):

```powershell
ollama pull qwen3:30b          # ~18.5 GB download, stored by Ollama outside this repository
ollama list                    # check that qwen3:30b is present
```

### Setup and start

```powershell
git clone https://github.com/aliasefoglu/wattsonai.git
cd wattsonai
powershell -ExecutionPolicy Bypass -File .\setup.ps1   # pip + npm install, build, checks Ollama and the model
powershell -ExecutionPolicy Bypass -File .\start.ps1   # backend :8000 + website :4173, warms up the model
powershell -ExecutionPolicy Bypass -File .\stop.ps1    # stops backend + website (Ollama keeps running)
```

* Website: http://127.0.0.1:4173 (`start.ps1 -Dev` uses the Vite dev server on :5173). API: http://127.0.0.1:8000.
* AI status: `GET /api/ai/health`. Backend status: `GET /api/health`.

### Configuration

Copy `.env.example` for the documented variables. Put real values **only** in a private, git-ignored `.env.wattson` file in
the project root:

| Variable | Meaning |
|---|---|
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_NUM_CTX`, `OLLAMA_TIMEOUT_SECONDS`, `OLLAMA_ENABLED` | Local model (defaults `http://127.0.0.1:11434`, `qwen3:30b`, `8192`) |
| `WATTSON_EMAIL_ENABLED`, `WATTSON_EMAIL_HOST`, `WATTSON_EMAIL_PORT`, `WATTSON_EMAIL_TLS` | Gmail SMTP: `true`, `smtp.gmail.com`, `587`, `true` (STARTTLS) |
| `WATTSON_EMAIL_USERNAME`, `WATTSON_EMAIL_APP_PASSWORD` | Sender account and its Google **App Password** (2-step verification → App passwords). Never the normal password |
| `WATTSON_ALERT_RECIPIENT` | Fixed operator address for all alert e-mails |
| `WATTSON_ADMIN_TOKEN` | Long random string for administrator actions |
| `WATTSON_PUBLIC_URL` | Base URL used in e-mail links |

Restart the backend after changing `.env.wattson`.

### Public demo

```powershell
powershell -ExecutionPolicy Bypass -File .\start-demo.ps1             # demo backend :8001 + Cloudflare Quick Tunnel
powershell -ExecutionPolicy Bypass -File .\start-demo.ps1 -NewTunnel  # force a new tunnel URL (updates vercel.json)
powershell -ExecutionPolicy Bypass -File .\watchdog-demo.ps1          # health check every 2 min, restarts if needed
powershell -ExecutionPolicy Bypass -File .\stop-demo.ps1
```

Vercel deploys the `main` branch automatically. Quick Tunnel URLs are temporary, and `start-demo.ps1` updates and pushes
`vercel.json` when the URL changes.

## Using the platform

1. **Məlumat mərkəzi** or the home page: upload the hourly `.xlsx`/`.csv` (metadata rows above the header are allowed).
   Columns are mapped automatically, or you can map them manually.
2. Follow the analysis stages. Then open **Enerji icmalı**, **Enerji israfı** (findings with evidence) and **Mühəndislik
   analizi**.
3. **Hesabatlar** exports the official 7-column findings table (Excel/CSV), the presentation, the cleaned data and a ZIP package.

CLI alternative:

```powershell
cd backend; $env:PYTHONIOENCODING="utf-8"
python -W ignore detector.py <dataset.xlsx> --out ..\outputs\reference_run
```

## Tests

```powershell
cd backend
python -m pytest -q -m "not slow"     # unit and integration tests (e-mail always through a mocked transport)
python -m pytest -q -m slow           # full analyses through the API
cd ..
npm run test:sim                      # Wattson Live simulation and control checks
npx tsc --noEmit -p .                 # type check
```

## Data, privacy and security

* `data/`, `outputs/`, spreadsheets, logs, model weights and every `.env.*` file except `.env.example` are git-ignored. The
  competition dataset is not part of this repository.
* The backend listens on 127.0.0.1 only. Uploads are size- and type-checked. Exported text is protected against spreadsheet
  formula injection.
* Public demo: anonymous per-visitor workspaces, per-IP rate limits, one analysis at a time, admin endpoints and `/docs`
  blocked, stale workspaces deleted automatically. Ollama is never exposed.

## Known limitations

* The meter is building-level. Room, equipment and cause attributions are modelled hypotheses and are labelled as such.
* The causal replay detector is a simple robust-z rule. It shows when a finding could have been noticed and is not a validated
  real-time product.
* The engineering analysis uses electricity only (no gas data) and takes 1–3 minutes on a CPU.
* The public demo depends on the operator's PC and a temporary Cloudflare Quick Tunnel, so it can be briefly unavailable while
  the tunnel is re-created.
* Live telemetry alerts are not implemented, because no telemetry source exists.

## Assets and licences

* Textures: ambientCG, CC0 1.0. Characters and motions: Adobe Mixamo (via the three.js example assets), used inside the
  application only. Fonts: Inter, Hanken Grotesk, Manrope, IBM Plex Mono, Instrument Serif (SIL OFL 1.1). The full list is in
  [`public/live/ASSETS.md`](public/live/ASSETS.md).
* The SOCAR mark in the 3D scene marks a *SOCAR-inspired* representative office for this hackathon. It is not an official SOCAR
  system, and SOCAR's trademark rights are unaffected.
* Qwen3 is distributed by its authors under its own licence and is downloaded separately through Ollama.
* No open-source licence has been chosen for the project's own code yet. All rights are reserved by the project owner until a
  licence is added.

## Project

Project owner: **Ali Huseynli** ([@aliasefoglu](https://github.com/aliasefoglu)).
AI tools (Claude Code) were used as an assistant during development. Analytical design, decisions and responsibility remain
with the project owner.

See [`CHANGELOG.md`](CHANGELOG.md) for the release history.
