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
| `/twin` | Configurable 3D digital twin of the building (measured building totals, simulated room allocation) |
| `/control` | Advisory smart-control simulation, pre-conditioning comparison, audit log |
| `/savings` | Savings scenarios, tariff, recovery factors (no double counting) |
| `/assistant` | Qənaətçi chat |
| `/reports` | Submission centre and exports |
| `/methodology` | Baseline cross-validation, synthetic validation and ablation |
| `/settings` | Building configuration, AI model and preferences |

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
