# Changelog

## 1.1.0 — 2026-12-10 (final hackathon release)

* **Engineering analysis (method 1.1.0):** non-working-day episodes are detected again and reported as independent findings.
  Non-working hours are grouped by the dataset's operational day (23:00 belongs to the next day), so the noise estimate is no
  longer inflated by one-hour pseudo-days. A daily allocation ledger makes the episodes own only the energy above the ordinary
  non-working-day level; the year-round finding owns the rest. Rejected or capped episodes return their energy to the year-round
  finding.
* **Engineering analysis:** the reference outdoor-airflow indicator uses the mean occupancy of working days 08:00–17:59
  (previously the 99th-percentile occupancy). The calculation inputs are shown on the page and in the Excel export.
* **Wattson Alert:** each completed analysis (including those of public demo visitors) produces one consolidated summary e-mail,
  built by the server and sent to the fixed operator address. It is rate limited per analysis, dataset fingerprint, visitor
  workspace and per day, and is delivered through a bounded serial queue. Deep links into a visitor's analysis open only for the
  administrator.
* README rewritten for the final release.

## 1.0.0 — 2026-12-10

* Central electricity tariff (default 0.125 AZN/kWh) used by every money figure.
* Wattson Alert: notification centre, Gmail SMTP delivery, historical replay alerts at the causal detection moment, e-mail deep
  links into Wattson Live.
* Independent engineering analysis page with its own findings, references, assumptions, audit and Excel export.

## 0.9 — 2026-12-07

* Wattson Live: interactive smart-building control (device registry, validated controls), walkable campus, BMS room, lift mirror.
* Open public demo: no login, anonymous per-visitor workspaces, fair-use limits; Cloudflare tunnel tooling.
* Initial public release of Wattson AI: data ingestion, baseline, anomaly detection, findings table, savings, forecast,
  Qənaətçi assistant, reports and the 3D building.
