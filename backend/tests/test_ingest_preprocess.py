import io

import pandas as pd
import pytest

from conftest import SAMPLES, has_samples, synthetic_hourly
from energenius.config import BuildingConfig
from energenius.ingest import SchemaError, ingest, map_columns
from energenius.preprocess import clean


def to_csv(df, sep=",", decimal=".", bom=False):
    txt = df.to_csv(index=False, sep=sep, decimal=decimal)
    return (("﻿" if bom else "") + txt).encode("utf-8")


def test_clean_csv_english_columns(syn_df):
    ing = ingest(to_csv(syn_df), "x.csv")
    assert ing.mapping["energy_kwh"] == "energy_kwh"
    assert ing.header_row == 0
    cr = clean(ing, BuildingConfig())
    assert len(cr.frame) == len(syn_df)
    assert abs(cr.frame.energy_kwh.sum() - syn_df.energy_kwh.sum()) < 1e-6


def test_semicolon_decimal_comma_bom(syn_df):
    ing = ingest(to_csv(syn_df, sep=";", decimal=",", bom=True), "x.csv")
    cr = clean(ing, BuildingConfig())
    assert abs(cr.frame.energy_kwh.sum() - syn_df.energy_kwh.sum()) < 0.5


def test_azerbaijani_headers_and_metadata_rows(syn_df):
    az = syn_df.rename(columns={"date": "Tarix", "hour": "Saat", "energy_kwh": "Elektrik enerjisi sərfiyyatı (kVt·saat)",
                                "day_type": "İş / qeyri-iş günü", "hour_type": "İş / qeyri-iş saatı",
                                "temperature": "Xarici temperatur (°C)", "occupancy": "İşçi / istifadəçi sayı"}).drop(columns=["datetime"])
    buf = io.BytesIO()
    with pd.ExcelWriter(buf) as w:
        pd.DataFrame([["Bina:", "A binası"], ["Dövr:", "2025"], [None, None]]).to_excel(w, index=False, header=False, startrow=0)
        az.to_excel(w, index=False, startrow=4)
    ing = ingest(buf.getvalue(), "x.xlsx")
    assert ing.header_row == 4
    for k in ("date", "hour", "energy_kwh", "day_type", "temperature", "occupancy"):
        assert k in ing.mapping, k
    assert len(clean(ing, BuildingConfig()).frame) == len(az)


def test_missing_energy_column_raises(syn_df):
    with pytest.raises(SchemaError) as e:
        ingest(to_csv(syn_df.drop(columns=["energy_kwh"]).rename(columns={"occupancy": "people"})), "x.csv")
    assert e.value.columns


def test_manual_mapping(syn_df):
    df = syn_df.rename(columns={"energy_kwh": "meter_A"})
    ing = ingest(to_csv(df), "x.csv", manual_mapping={"energy_kwh": "meter_A"})
    assert ing.mapping_confidence["energy_kwh"] == "manual"


def test_optional_columns_missing(syn_df):
    ing = ingest(to_csv(syn_df[["datetime", "energy_kwh"]]), "x.csv")
    cr = clean(ing, BuildingConfig())
    assert len(cr.frame) == len(syn_df)
    assert any("İsteğe bağlı" in w for w in ing.warnings)


def test_gaps_duplicates_negatives_never_zero_filled(syn_df):
    df = syn_df.copy()
    df = df.drop(index=range(100, 110))                     # 10-hour gap
    df = pd.concat([df, df.iloc[[5]]])                       # duplicate
    df.loc[df.index[50], "energy_kwh"] = -12.0               # negative
    cr = clean(ingest(to_csv(df), "x.csv"), BuildingConfig())
    f = cr.frame
    assert len(f) == len(syn_df)                             # full hourly range restored
    assert f.energy_kwh.isna().sum() >= 11                   # gap + negative are missing, not zero
    assert (f.energy_kwh.fillna(1) != 0).all()
    codes = {i.code for i in cr.issues}
    assert codes  # issues are reported


def test_sub_hourly_aggregated():
    df = synthetic_hourly(days=10)
    ts = pd.to_datetime(df.datetime)
    q = pd.DataFrame({"datetime": pd.date_range(ts.iloc[0], periods=len(df) * 4, freq="15min").strftime("%Y-%m-%d %H:%M:%S"),
                      "energy_kwh": df.energy_kwh.repeat(4).values / 4})
    cr = clean(ingest(to_csv(q), "x.csv"), BuildingConfig())
    assert len(cr.frame) == len(df)
    assert abs(cr.frame.energy_kwh.sum() - df.energy_kwh.sum()) < 0.01


def test_leap_year_full_year():
    df = synthetic_hourly(days=366, start="2024-01-01")
    cr = clean(ingest(to_csv(df), "x.csv"), BuildingConfig())
    assert len(cr.frame) == 8784


def test_building_identifier_filter(syn_df):
    a = syn_df.assign(building_id="A")
    b = syn_df.assign(building_id="B", energy_kwh=syn_df.energy_kwh * 2)
    data = to_csv(pd.concat([a, b]))
    ing_a = ingest(data, "x.csv", building="A")
    ing_b = ingest(data, "x.csv", building="B")
    assert {x["id"] for x in ing_a.buildings} == {"A", "B"}
    assert len(ing_a.raw) == len(syn_df) and ing_a.building == "A"
    assert ing_a.fingerprint != ing_b.fingerprint               # evidence IDs differ per building
    sa = clean(ing_a, BuildingConfig()).frame.energy_kwh.sum()
    sb = clean(ing_b, BuildingConfig()).frame.energy_kwh.sum()
    assert abs(sb - 2 * sa) < 1


def test_column_mapping_does_not_take_building_for_energy():
    m, _ = map_columns(["Tarix", "Saat", "Elektrik enerjisi sərfiyyatı", "Bina"])
    assert m["energy_kwh"] == "Elektrik enerjisi sərfiyyatı" and m["building"] == "Bina"


@pytest.mark.skipif(not has_samples(), reason="reference dataset not present")
def test_reference_dataset_statistics():
    p = SAMPLES / "Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx"
    ing = ingest(p.read_bytes(), p.name)
    f = clean(ing, BuildingConfig()).frame
    assert len(f) == 8760
    assert round(float(f.energy_kwh.sum()), 2) == 1199912.91
    assert f.energy_kwh.isna().sum() == 0


@pytest.mark.parametrize("raw,val", [("84.225", 84.225), ("84,225", 84.225), ("1.234,5", 1234.5), ("1,234.5", 1234.5),
                                     ("1.234.567", 1234567), ("-2,5", -2.5), ("1 234,5", 1234.5), ("12", 12.0)])
def test_number_parsing_conventions(raw, val):
    from energenius.ingest import _to_float
    assert abs(_to_float(raw) - val) < 1e-9
