# Wattson AI

Local energy-intelligence platform for the ENERGY AI HACKATHON ("A binası"). It reads an hourly meter dataset and models the expected normal consumption. It then detects periods of excess consumption with evidence and exports the official 7-column findings table. A local Qwen model explains the findings through the Azerbaijani assistant **Qənaətçi**. Everything runs offline on one Windows PC. There are no paid APIs and no cloud calls, and the data never leaves the machine.

```
Browser (React + Three.js)  ──/api──►  FastAPI (Python)  ──►  analytical engine (pandas / scikit-learn)
        ▲                                   │
        └──────────── JSON ◄────────────────┴──►  Ollama (qwen3:30b, http://127.0.0.1:11434)
```

The Python engine computes **every number** (kWh, dates, savings). Qwen only receives verified facts from the engine and explains them. Its answers are checked automatically for numbers and evidence IDs that do not exist in the analysis.

## 1. Requirements

| Component | Version tested |
|---|---|
| Windows 11, 32 GB RAM, CPU only | i7-13620H, no discrete GPU |
| Python | 3.13 (Anaconda) — see `backend/requirements.txt` |
| Node.js | 22 |
| Ollama | 0.40.19 with `qwen3:30b` (Q4_K_M, ~18.5 GB) |

## 2. Install and start

```powershell
cd C:\Users\Ali\Desktop\energenius
powershell -ExecutionPolicy Bypass -File .\setup.ps1     # one time: pip + npm install, build, checks Ollama/model
powershell -ExecutionPolicy Bypass -File .\start.ps1     # backend :8000 + website :4173, warms up the model
powershell -ExecutionPolicy Bypass -File .\stop.ps1      # stop backend + website (Ollama keeps running)
```

* Website: **http://127.0.0.1:4173** (production build). Run `start.ps1 -Dev` to use the Vite dev server on http://127.0.0.1:5173.
* Backend API: **http://127.0.0.1:8000**. Interactive API docs are at http://127.0.0.1:8000/docs.
* Manual start (two terminals):
  ```powershell
  cd backend; $env:PYTHONIOENCODING="utf-8"; python -m uvicorn energenius.api:app --host 127.0.0.1 --port 8000
  npm run dev        # or: npm run build; npm run preview
  ```

### Local AI configuration (`.env.example`)
`OLLAMA_MODEL` (default `qwen3:30b`), `OLLAMA_BASE_URL`, `OLLAMA_TIMEOUT_SECONDS` (300), `OLLAMA_THINK` (false), `OLLAMA_NUM_CTX` (8192) and `OLLAMA_ENABLED`. You can also switch the model at runtime with `PUT /api/ai/config {"model": "qwen3:8b"}` or in **Tənzimləmələr**. Without Ollama the whole platform still works. Qənaətçi then returns clearly labelled deterministic summaries.

**Performance on this PC (CPU only):** a grounded chat answer takes roughly 1–3 minutes, and the first call adds about 45 s to load the model. After each analysis the backend pre-generates engineering reports for the 3 largest findings in the background (`/api/ai/prefetch`), so these open instantly during a demo. A full analysis takes 36 s on an idle machine. Do not run two analyses, or the validation suite, at the same time as a demo.

## 3. Analysing a new competition dataset

1. Open the website. **Ana səhifə:** drop the `.xlsx` / `.csv` onto the central building in the 3D city, or click **Dataset yüklə və analiz et**. Alternatively, use **Məlumat mərkəzi**, which also accepts the equipment workbook and supports manual column mapping.
2. The backend detects the header row automatically (metadata rows above it are allowed). It maps Azerbaijani or English column names, validates the data and reports quality issues. It then trains the baselines and detects findings. Progress is shown stage by stage.
3. If columns cannot be recognised, **Məlumat mərkəzi** asks for a manual mapping. Only the date or datetime column and the energy column are required. Temperature, occupancy, day type and a building identifier are optional.
4. If the dataset contains a building-ID column, each building can be analysed separately, and the city colours one block per analysed building.

CLI alternative (no website):
```powershell
cd backend; $env:PYTHONIOENCODING="utf-8"
python -W ignore detector.py ..\data\samples\Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx --equipment ..\data\samples\Avadanliqlar_Uzre_Illik_Istehlak_2025_v2.xlsx --out ..\outputs\reference_run
```

## 4. Official report

**Hesabatlar** page, or the API directly (`<id>` = analysis id shown on the dashboard):

| Output | Endpoint |
|---|---|
| Official findings table, Excel (exactly the 7 required columns, ≤ 25 rows, plus evidence, savings, quality and metadata sheets) | `/api/export/<id>/xlsx` |
| Same table as CSV (UTF-8) | `/api/export/<id>/csv` |
| 7-slide presentation (HTML 16:9; print to PDF from the browser) | `/api/export/<id>/slides` |
| Presentation text (markdown) | `/api/export/<id>/presentation` |
| Cleaned hourly data with baseline and event IDs | `/api/export/<id>/cleaned` |
| Everything in one ZIP | `/api/export/<id>/package` |

You can include or exclude findings before export (`?exclude=EV-…`). The table is validated against the official rules: allowed dayparts, date order, at most 25 rows and the column order.

## 5. Pages

| Route | Purpose |
|---|---|
| `/` | Interactive residential city (houses, school, streets, trees, people, lit windows, energy flow). Drop a dataset on the central building to run the real analysis. Buildings are coloured only from real analyses. |
| `/dashboard` | KPIs (measured / expected / excess / savings), daily and monthly charts, anomaly timeline, top findings |
| `/data` | Upload, schema mapping, quality report, analysis history |
| `/analytics` | Hourly profiles, heatmaps, work vs non-work days, temperature response, monthly trends |
| `/waste` | Findings table, evidence panel (measured vs expected, 4 methods, source rows), AI engineering report |
| `/live` | **Wattson Live** — 3D building, historical replay of the uploaded dataset (mode A), hypothetical interventions (mode B), labelled demo scenarios (mode C), device registry and controls, Wattson Explore walk-through |
| `/engineering` | **Mühəndislik analizi** — independent engineering model (change-point + per-person reference), its own ≤ 25 findings, references, assumptions, audit, comparison with the Wattson model, separate Excel export |
| `/control` | Advisory smart-control simulation, pre-conditioning comparison, audit log |
| `/savings` | Savings scenarios, tariff, recovery factors (no double counting) |
| `/assistant` | Qənaətçi chat |
| `/reports` | Submission centre and exports |
| `/methodology` | Baseline cross-validation, synthetic validation and ablation |
| `/settings` | Building configuration, **electricity tariff**, **notification settings (Bildiriş parametrləri)**, AI model and preferences |

## 6. Tests

```powershell
cd backend
python -m pytest -q -m "not slow"          # 43 unit/integration tests (~1 min on an idle machine)
python -m pytest -q -m slow                # full analysis through the API
python scripts\api_smoke.py --ai           # 27 live API checks against a running backend, incl. Qwen
python scripts\ui_e2e.py                   # browser: every route, console errors, screenshots (needs `pip install playwright`)
python scripts\ui_flow.py                  # browser: drop dataset on the city -> analysis -> evidence -> chat
python scripts\validate.py --seed 2026     # synthetic validation on a held-out seed
```

See `docs/METHODOLOGY.md` for the method, the validation results and the limitations. `DEVELOPMENT_PROGRESS.md` is the running development log.

## 7. Data and privacy

`data/` and `outputs/` are git-ignored. Uploaded files are stored only under `data/uploads`. The backend listens on 127.0.0.1 only, CORS is limited to the local website, uploads are size- and type-checked, and exported text is protected against spreadsheet formula injection.

## 8. Electricity tariff

One tariff for every money figure (dashboard, savings, findings, alerts, Wattson Live, chat, Excel exports):
**money = energy (kWh) × tariff (AZN/kWh)**. Default 12.5 qəpik/kWh = **0.125 AZN/kWh**, category *3.2.2 "Digər, o cümlədən
avtomobillərə elektrik enerjisinin satışını həyata keçirən elektrik doldurma məntəqələri"* (Tarif Şurası, decision of 29.12.2024).
It is a demonstration default — check which tariff legally applies to the building and its effective period before quoting it.
Change it in **Tənzimləmələr → Elektrik tarifi** (or on the savings page). A new tariff re-prices only money: measurements,
detection and kWh savings never change. Totals are summed from unrounded values and rounded half-up to 2 decimals for display
(`backend/energenius/tariff.py`).

## 9. Independent engineering analysis (Mühəndislik analizi)

`backend/energenius/engineering/` adapts the supplied reference implementation `israf_qenaet.py` as a **separate** methodology;
the Wattson model is unchanged and the two are never merged or forced to agree.

* Temperature-dependent base load B(T) from empty working-day nights; 5-parameter change-point model (ASHRAE Guideline 14 style);
  occupancy-normalised per-person reference r(hour, T) (25 % quantile first, then the median of clean days, 6 iterations).
* Own detection per daypart, own ≤ 25 official findings, savings (90 % for rule-closable waste, fault waste minus the first 5 days).
* Indicators: occupant sensible/latent heat (73.3 + 58.6 W, shown separately — never double-counted, it is inside the empirical
  reference), cooling COP 2.96 (EER 10.1), ventilation 2.5 L/s·person + 0.3 L/s·m², energy intensity vs the CIBSE TM46
  *electricity* benchmark 95 kWh/m²·yr (the 120 kWh/m²·yr fossil benchmark is never added to electricity).
* Reference registry with editions and verification status (`engineering/references.py`). Values marked *supplied* must be
  confirmed against a licensed copy of the standard; nothing claims regulatory compliance.
* **Audit of the supplied code** (fixed): interpolation before chronological sorting, missing occupancy filled with 0, interpolated
  consumption treated as measured, the same non-work kWh counted twice (year-round finding + episodes), the 25-row cap applied after
  the aggregates, money rounded to whole AZN per finding before summing, crashes on empty regression subsets. Centred rolling windows
  (look-ahead) are kept because the method is a retrospective audit — the causal replay detector below is the no-look-ahead counterpart.
* API: `POST /api/engineering/run`, `GET /api/engineering/<id>`, `GET /api/engineering/<id>/export.xlsx`, `GET /api/engineering/references`.
  Runs in the background (~1–3 min on a CPU).

## 10. Wattson Alert — notifications and e-mail

Alert sources are never mixed: **Tarixi analiz nəticəsi** (finding of an uploaded past dataset), **Simulyasiya xəbərdarlığı**
(historical replay or a synthetic demo scenario) and **Canlı monitorinq xəbərdarlığı** (only for real telemetry — none is connected,
so none is created). Every alert stores dataset id, analysis id, finding id, event start/end, detection time, kWh, AZN (selected tariff),
cause hypothesis, recommendation and delivery status. Stable dedup keys prevent repeats on refresh, pause/resume or replays.

* **Notification centre:** bell in the top bar (unread count, details, *3D simulyasiyada göstər*, mark as read; polled every 20 s).
* **Historical replay:** the replay raises its alert when the clock reaches the **causal detection moment** — the first day a detector
  using only past data (same day type, similar temperature, last 56 days) would have flagged the finding — not the anomaly's start.
  E-mails show both (estimated start and causal detection). Findings the causal detector cannot see are labelled retrospective.
* **E-mail (free):** SMTP of an account you authorise, e.g. Gmail with an **App Password** (2-step verification → App passwords).
  Never the ordinary password. Create a private, git-ignored file `.env.wattson` in the project root:
  ```env
  WATTSON_EMAIL_ENABLED=true
  WATTSON_EMAIL_HOST=smtp.gmail.com
  WATTSON_EMAIL_PORT=587
  WATTSON_EMAIL_USERNAME=sender.account@gmail.com
  WATTSON_EMAIL_APP_PASSWORD=xxxxxxxxxxxxxxxx
  WATTSON_ALERT_RECIPIENT=aliasefoglu@gmail.com
  WATTSON_EMAIL_TLS=true
  WATTSON_EMAIL_COOLDOWN_MINUTES=15
  WATTSON_ADMIN_TOKEN=<long random string>
  WATTSON_PUBLIC_URL=https://wattsonai.vercel.app
  ```
  Restart the backend, open **Tənzimləmələr → Bildiriş parametrləri**, enter the administrator token (kept only in that browser),
  enable e-mail and press **Test emaili göndər** once.
* **Protection:** e-mail is sent only when SMTP is configured, the administrator enabled it, the source and minimum severity allow it,
  the request carries the administrator token, the per-alert cooldown passed and the global caps (default 6/hour, 20/day) are not
  reached. The recipient comes only from the server configuration. Public visitors see alerts of their own workspace only and
  can never send e-mail. Delivery runs in a background thread (3 attempts, back-off); analyses are never blocked.
* **E-mail links** carry an opaque random token (`/live?alert=…`, 14-day expiry) — no raw dataset ids — that opens the finding at its
  exact date and hour in Wattson Live.

## 11. Wattson Live modes and historical replay

* **A — Tarixi müşahidə:** replay of the uploaded dataset's measured hourly values (weather, occupancy, work/non-work day, building load)
  — never replaced by random values; room-level distribution is modelled and labelled.
* **B — Alternativ idarəetmə simulyasiyası:** the same historical conditions with hypothetical interventions (setpoints, lighting,
  ventilation, schedules, policies). The measured data is never overwritten.
* **C — Demo simulyasiya:** labelled synthetic scenarios (holiday waste, chiller degradation, after-hours, heating/cooling conflict,
  meeting room) — kept apart from measured results.
* Timeline: date and hour pickers, previous/next day, previous/next anomaly, play/pause, speed, reset. Deep links:
  `/live?finding=<EV-id>`, `/live?at=YYYY-MM-DDTHH:MM`, `/live?alert=<token>`.

## 12. Security of the public demo

Open without login (per-visitor anonymous workspaces, rate and size limits, one analysis at a time, admin endpoints blocked).
Alert settings, the test-e-mail endpoint and any e-mail delivery require `WATTSON_ADMIN_TOKEN`; SMTP credentials never leave the
server. Ollama is never exposed. Do not commit `.env.wattson`, datasets, `outputs/`, model weights (`ollama pull qwen3:30b`
downloads ~18.5 GB locally) or logs — all are git-ignored.

## 13. Known limitations

* The meter is building-level: room, equipment and cause are modelled hypotheses, labelled as such; virtual controls never reach
  a real BMS.
* The causal replay detector is a simple robust-z rule; it is a demonstration of *when* a finding could have been noticed, not a
  validated real-time product.
* The engineering analysis takes 1–3 minutes on a CPU and uses only electricity data (no gas).
* E-mail delivery works only after the owner adds SMTP credentials; it has not been verified until a real test e-mail is sent.
* Live telemetry alerts are not implemented (no telemetry source).
