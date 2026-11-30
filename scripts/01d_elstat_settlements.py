"""ELSTAT 2021 census: permanent population per settlement, joined to ELSTAT's
official settlement locations by the 10-digit geographic code.

Sources (statistics.gr, free reuse with attribution):
  data/raw/elstat/MON_PLI_DHM_OIKISN_2021.xlsx         population by settlement, 29.03.2024
  data/raw/elstat/oikismoi_2021/.../Settlements2021.shp settlement points (EPSG:2100)
Output: data/processed/settlements_elstat.geojson (Western Macedonia only, WGS84)
"""
import json
from pathlib import Path

import geopandas as gpd
import openpyxl

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/elstat"
REGION = "ΠΕΡΙΦΕΡΕΙΑ ΔΥΤΙΚΗΣ ΜΑΚΕΔΟΝΙΑΣ"

ws = openpyxl.load_workbook(RAW / "MON_PLI_DHM_OIKISN_2021.xlsx", read_only=True).active
rows = list(ws.iter_rows(min_row=2, values_only=True))
start = next(i for i, r in enumerate(rows) if r[1] == 3 and r[5] == REGION)
end = next(i for i in range(start + 1, len(rows)) if rows[i][1] <= 3)

recs, unit, muni = [], None, None
for _, level, _, _, code, name, pop in rows[start:end]:
    if level == 4:
        unit = name.replace("ΠΕΡΙΦΕΡΕΙΑΚΗ ΕΝΟΤΗΤΑ ", "").title()
    elif level == 5:
        muni = name.replace("ΔΗΜΟΣ ", "").title()
    elif level == 8:
        recs.append({"code": str(code).strip(), "name": name.split(",")[0].strip(),
                     "name_full": name, "population": int(pop),
                     "municipality": muni, "regional_unit": unit})
total = rows[start][6]
assert sum(r["population"] for r in recs) == total, "settlement sum != region total"

pts = gpd.read_file(next(RAW.glob("oikismoi_2021/**/Settlements2021.shp"))).to_crs(4326)
pts = pts.drop_duplicates("KALCODE").set_index("KALCODE")
# The locations file carries Kolokynthou under a different code than the population table.
CODE_ALIAS = {"1601090102": "1601090601"}
table_codes = {r["code"] for r in recs}
feats, missing = [], []
for r in recs:
    alias = CODE_ALIAS.get(r["code"])
    if r["code"] not in pts.index and alias in pts.index and alias not in table_codes:
        assert pts.loc[alias, "OIKISMOS"] == r["name_full"]
        pts = pts.rename(index={alias: r["code"]})
    if r["code"] not in pts.index:
        missing.append(r)
        continue
    g = pts.loc[r["code"], "geometry"]
    feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [g.x, g.y]},
                  "properties": r})
(ROOT / "data/processed/settlements_elstat.geojson").write_text(
    json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False))
print(f"{len(recs)} settlements in table, {len(feats)} located, population {total:,}")
print("zero population:", sum(r["population"] == 0 for r in recs))
for r in missing:
    print("  no location:", r["code"], r["name_full"], r["population"])
