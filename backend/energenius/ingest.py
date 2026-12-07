"""Dataset ingestion: file reading, header detection and column mapping.

Supports the raw organiser workbook (Azerbaijani headers after metadata rows),
the cleaned English CSV, and reasonable variants (other header rows, delimiters,
decimal commas, Excel serial dates, BOMs). Mapping is never silent: every
canonical field records which source column it came from and how confident the
match was. Required fields that cannot be mapped raise ``SchemaError`` carrying
the candidate columns so the UI can ask the user for a manual mapping.
"""
from __future__ import annotations

import csv
import hashlib
import io
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

CANONICAL = {
    "datetime": "Tarix və saat (birləşmiş)",
    "date": "Tarix",
    "hour": "Saat",
    "energy_kwh": "Elektrik enerjisi sərfiyyatı (kVt·saat)",
    "day_type": "İş / qeyri-iş günü",
    "hour_type": "İş / qeyri-iş saatı",
    "temperature": "Xarici temperatur (°C)",
    "occupancy": "İşçi / istifadəçi sayı",
    "note": "Qeyd",
    "building": "Bina identifikatoru",
}
REQUIRED = ("energy_kwh",)

# Normalised keyword patterns -> canonical field. Order matters (more specific first).
_PATTERNS: list[tuple[str, list[str]]] = [
    ("energy_kwh", [r"^energy(_kwh)?$", r"elektrik", r"enerji", r"serfiyyat", r"istehlak", r"kwh", r"kvt", r"consumption", r"load"]),
    ("hour_type", [r"^hour_type$", r"is\s*/\s*qeyri.?is\s*saat", r"saat.*tip", r"working.?hour", r"hour.?type"]),
    ("day_type", [r"^day_type$", r"is\s*/\s*qeyri.?is\s*gun", r"gun.*tip", r"working.?day", r"day.?type", r"calendar"]),
    ("temperature", [r"^temp", r"temperatur", r"xarici", r"outdoor", r"°c"]),
    ("occupancy", [r"^occupancy$", r"isci", r"istifadeci", r"insan", r"occupan", r"people", r"headcount"]),
    ("building", [r"^building(_?id)?$", r"^bina(_?id| kodu| adi| no)?$", r"^site(_?id)?$", r"^obyekt", r"building.?(id|name|code)", r"meter.?id"]),
    ("note", [r"^note", r"qeyd", r"comment", r"remark"]),
    ("datetime", [r"^datetime$", r"^timestamp$", r"tarix\s*(ve|/)\s*saat", r"date.?time"]),
    ("date", [r"^date$", r"^tarix$", r"^tarix", r"^day$", r"gun$"]),
    ("hour", [r"^hour$", r"^saat$", r"^saat", r"^time$", r"^vaxt"]),
]

_AZ_FOLD = str.maketrans({"ə": "e", "Ə": "e", "ı": "i", "İ": "i", "ş": "s", "Ş": "s", "ç": "c", "Ç": "c",
                          "ğ": "g", "Ğ": "g", "ö": "o", "Ö": "o", "ü": "u", "Ü": "u"})


def norm(text: Any) -> str:
    s = unicodedata.normalize("NFKC", str(text)).strip()
    s = s.translate(_AZ_FOLD).lower()
    s = re.sub(r"\s+", " ", s)
    return s


class SchemaError(ValueError):
    def __init__(self, message: str, columns: list[str] | None = None, mapping: dict | None = None):
        super().__init__(message)
        self.columns = columns or []
        self.mapping = mapping or {}


@dataclass
class IngestResult:
    raw: pd.DataFrame                      # rows below the header, untouched values
    mapping: dict[str, str]                # canonical -> source column
    mapping_confidence: dict[str, str]
    header_row: int | None
    metadata: dict[str, str]
    source_columns: list[str]
    file_kind: str
    sheet: str | None
    fingerprint: str
    warnings: list[str] = field(default_factory=list)
    buildings: list[dict] = field(default_factory=list)   # [{id, rows}] when a building column exists
    building: str | None = None                            # the building this result was filtered to


def fingerprint_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def _score_header_row(values: list[Any]) -> int:
    score = 0
    for v in values:
        if v is None or (isinstance(v, float) and np.isnan(v)):
            continue
        n = norm(v)
        for _, pats in _PATTERNS:
            if any(re.search(p, n) for p in pats):
                score += 1
                break
    return score


def detect_header(frame: pd.DataFrame, max_scan: int = 40) -> int:
    """Return index of the row that most looks like the header (>=2 recognised cells)."""
    best, best_score = 0, -1
    for i in range(min(max_scan, len(frame))):
        s = _score_header_row(list(frame.iloc[i].values))
        if s > best_score:
            best, best_score = i, s
    if best_score < 2:
        raise SchemaError("Başlıq sətri aşkarlanmadı (tanınan sütun adları tapılmadı).",
                          columns=[str(c) for c in frame.iloc[0].values])
    return best


def _metadata_from_rows(frame: pd.DataFrame, header_row: int) -> dict[str, str]:
    meta: dict[str, str] = {}
    for i in range(header_row):
        vals = [v for v in frame.iloc[i].values if not (v is None or (isinstance(v, float) and np.isnan(v)))]
        vals = [str(v).strip() for v in vals if str(v).strip()]
        # Pairs "Key:" value
        j = 0
        while j < len(vals):
            if vals[j].endswith(":") and j + 1 < len(vals):
                meta[vals[j].rstrip(":").strip()] = vals[j + 1]
                j += 2
            else:
                if i == 0 and "title" not in meta:
                    meta["title"] = vals[j]
                elif vals[j].lower().startswith("qeyd"):
                    meta["Qeyd"] = vals[j]
                j += 1
    return meta


def map_columns(columns: list[str], manual: dict[str, str] | None = None) -> tuple[dict[str, str], dict[str, str]]:
    mapping: dict[str, str] = {}
    conf: dict[str, str] = {}
    used: set[str] = set()
    if manual:
        for canon, src in manual.items():
            if src not in columns:
                raise SchemaError(f"Əl ilə seçilmiş sütun tapılmadı: {src}", columns=columns)
            mapping[canon] = src
            conf[canon] = "manual"
            used.add(src)
    for canon, pats in _PATTERNS:
        if canon in mapping:
            continue
        for strict_pass in (True, False):
            hit = None
            for c in columns:
                if c in used:
                    continue
                n = norm(c)
                if strict_pass and n == canon:
                    hit = c
                    break
                if not strict_pass and any(re.search(p, n) for p in pats):
                    hit = c
                    break
            if hit is not None:
                mapping[canon] = hit
                conf[canon] = "exact" if strict_pass else "pattern"
                used.add(hit)
                break
    # A combined datetime column already covers date+hour; prefer it only if it actually carries time.
    return mapping, conf


def _read_csv_bytes(data: bytes) -> pd.DataFrame:
    text = None
    for enc in ("utf-8-sig", "utf-8", "cp1254", "latin-1"):
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    assert text is not None
    sample = text[:20000]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        sep = dialect.delimiter
    except csv.Error:
        sep = ";" if sample.count(";") > sample.count(",") else ","
    return pd.read_csv(io.StringIO(text), sep=sep, header=None, dtype=object, keep_default_na=False, na_values=[""])


def read_table(data: bytes, filename: str, sheet: str | None = None) -> tuple[pd.DataFrame, str, str | None]:
    ext = Path(filename).suffix.lower()
    if ext in (".xlsx", ".xlsm", ".xls"):
        if ext == ".xlsm":
            pass  # openpyxl never executes macros; data only.
        xl = pd.ExcelFile(io.BytesIO(data))
        chosen = sheet
        if chosen is None:
            # pick the sheet with the most rows
            sizes = {s: xl.parse(s, header=None, nrows=None).shape[0] for s in xl.sheet_names}
            chosen = max(sizes, key=sizes.get)
        frame = xl.parse(chosen, header=None, dtype=object)
        return frame, "excel", chosen
    if ext in (".csv", ".txt", ".tsv"):
        return _read_csv_bytes(data), "csv", None
    raise SchemaError(f"Dəstəklənməyən fayl növü: {ext}. Yalnız .xlsx, .xls, .csv qəbul olunur.")


def ingest(data: bytes, filename: str, manual_mapping: dict[str, str] | None = None,
           header_row: int | None = None, sheet: str | None = None, building: str | None = None) -> IngestResult:
    frame, kind, chosen_sheet = read_table(data, filename, sheet)
    frame = frame.dropna(how="all", axis=1)
    if header_row is None:
        header_row = detect_header(frame)
    header = [str(v).strip() if v is not None and not (isinstance(v, float) and np.isnan(v)) else f"col_{i}"
              for i, v in enumerate(frame.iloc[header_row].values)]
    # de-duplicate header names
    seen: dict[str, int] = {}
    for i, h in enumerate(header):
        if h in seen:
            seen[h] += 1
            header[i] = f"{h}_{seen[h]}"
        else:
            seen[h] = 0
    body = frame.iloc[header_row + 1:].copy()
    body.columns = header
    body = body.dropna(how="all").reset_index(drop=True)
    meta = _metadata_from_rows(frame, header_row)
    mapping, conf = map_columns(header, manual_mapping)
    warnings: list[str] = []
    if "energy_kwh" not in mapping:
        raise SchemaError("Enerji sərfiyyatı sütunu müəyyən edilmədi. Sütunları əl ilə uyğunlaşdırın.",
                          columns=header, mapping=mapping)
    if "datetime" not in mapping and "date" not in mapping:
        raise SchemaError("Tarix sütunu müəyyən edilmədi. Sütunları əl ilə uyğunlaşdırın.",
                          columns=header, mapping=mapping)
    for opt in ("temperature", "occupancy", "day_type", "hour_type"):
        if opt not in mapping:
            warnings.append(f"İsteğe bağlı sütun tapılmadı: {CANONICAL[opt]}")
    fp = fingerprint_bytes(data)
    buildings: list[dict] = []
    chosen: str | None = None
    if "building" in mapping:
        col = body[mapping["building"]].astype(str).str.strip()
        counts = col[col.ne("") & col.ne("nan")].value_counts()
        buildings = [{"id": str(k), "rows": int(v)} for k, v in counts.items()]
        if len(buildings) > 1:
            ids = [b["id"] for b in buildings]
            chosen = building if building in ids else ids[0]
            if building and building not in ids:
                warnings.append(f"Seçilmiş bina tapılmadı ({building}); ən çox sətirli bina götürüldü.")
            if not building:
                warnings.append(f"Datasetdə {len(ids)} bina var; analiz '{chosen}' üçün aparılır. Digər binanı seçə bilərsiniz.")
            body = body[col == chosen].reset_index(drop=True)
            # evidence IDs derive from the fingerprint, so each building gets its own
            fp = hashlib.sha256((fp + "|" + chosen).encode()).hexdigest()
        elif len(buildings) == 1:
            chosen = buildings[0]["id"]
    return IngestResult(raw=body, mapping=mapping, mapping_confidence=conf, header_row=header_row,
                        metadata=meta, source_columns=header, file_kind=kind, sheet=chosen_sheet,
                        fingerprint=fp, warnings=warnings, buildings=buildings, building=chosen)


def read_equipment(data: bytes, filename: str) -> pd.DataFrame:
    """Parse the annual equipment-group workbook into (group, kwh, share_pct)."""
    frame, _, _ = read_table(data, filename)
    frame = frame.dropna(how="all", axis=1)
    rows = []
    for _, r in frame.iterrows():
        vals = [v for v in r.values if not (v is None or (isinstance(v, float) and np.isnan(v)))]
        if len(vals) < 2:
            continue
        name = str(vals[0]).strip()
        num = _to_float(vals[1])
        if num is None or norm(name) in ("cemi", "total", "cem"):
            continue
        share = _to_float(vals[2]) if len(vals) > 2 else None
        rows.append({"group": name, "kwh": num, "share_pct": share})
    if not rows:
        raise SchemaError("Avadanlıq faylında qrup/istehlak sətirləri tapılmadı.")
    out = pd.DataFrame(rows)
    total = out.kwh.sum()
    out["share_calc_pct"] = out.kwh / total * 100
    return out


def _to_float(v: Any) -> float | None:
    """Parse a number written with either decimal convention, without guessing from digit counts.
    Both separators present -> the last one is the decimal mark ("1.234,5", "1,234.5").
    A single '.' or ',' -> decimal mark ("84.225" is 84.225, "84,225" is 84.225).
    A repeated separator -> thousands grouping ("1.234.567", "1,234,567")."""
    if isinstance(v, (int, float, np.number)) and not (isinstance(v, float) and np.isnan(v)):
        return float(v)
    s = str(v).strip().replace(" ", "").replace(" ", "").replace(" ", "").replace("−", "-")
    if not s:
        return None
    has_dot, has_comma = "." in s, "," in s
    if has_dot and has_comma:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif has_comma:
        s = s.replace(",", "") if s.count(",") > 1 else s.replace(",", ".")
    elif has_dot and s.count(".") > 1:
        s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return None
