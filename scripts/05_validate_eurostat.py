"""Benchmark our hospital travel-time raster against Eurostat/GISCO accessibility grids.

Eurostat product (see data/raw/eurostat/README.txt):
  euro_access_healthcare_<year>_CAR_S_<res>_v2026_10.tif, EPSG:3035, band 1 = N1
  (driving time to nearest healthcare service, SECONDS), band 2 = AN3 (mean of 3 nearest).
  The 1000 m grid is the (lower) MEDIAN of the valid 100 m cells in each 1 km cell
  (Pysco step3; checked exactly against the 100 m clip for this area).
  Their 100 m cells take the time of the nearest graph node within 1500 m, with the
  off-network leg at 15 km/h; ours uses 5 km/h walking to the nearest OSM node.

Comparisons
  1. 1 km cells whose centre lies in Western Macedonia: Eurostat N1 (2026, also 2023)
     vs min / p10 / median of our 100 m cells falling in the 1 km cell. Headline = min
     (like-for-like on-road value, as requested); median also reported.
  2. 100 m cell-by-cell vs the Eurostat 100 m clip, restricted to cells within 100 m of
     one of our road nodes (both models' off-road leg <= ~1 min there).
  3. 547 settlements: our `minutes` vs Eurostat 1 km and 100 m values at the point.

Output: data/processed/validation/eurostat_check.csv (one row per 1 km cell).
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
import rasterio
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import contains_xy
from shapely.geometry import Point, shape
from shapely.ops import transform as shp_transform

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "data/processed"
E = ROOT / "data/raw/eurostat"
OUT = P / "validation"
VER = "v2026_10"
F1K = {y: E / f"euro_access_healthcare_{y}_CAR_S_1000m_{VER}.tif" for y in ("2026", "2023")}
F100 = E / f"euro_access_healthcare_2026_CAR_S_100m_{VER}_WMacedonia_clip.tif"
NEAR_ROAD_M = 100.0
BANDS = [0, 15, 30, 45, 60, np.inf]
BLAB = ["<15", "15-30", "30-45", "45-60", ">60"]
RU = {"Κοζάνης": "Kozani", "Γρεβενών": "Grevena", "Καστοριάς": "Kastoria", "Φλώρινας": "Florina"}

t4326_3035 = Transformer.from_crs(4326, 3035, always_xy=True)
t2100_3035 = Transformer.from_crs(2100, 3035, always_xy=True)
t3035_4326 = Transformer.from_crs(3035, 4326, always_xy=True)
t4326_2100 = Transformer.from_crs(4326, 2100, always_xy=True)


def stats(ours, ref, label):
    m = np.isfinite(ours) & np.isfinite(ref)
    o, r = ours[m], ref[m]
    d = o - r
    out = dict(comparison=label, n=int(m.sum()))
    if m.sum() < 3:
        return out
    rr = r > 0.5
    out.update(
        median_diff=np.median(d), mean_diff=d.mean(),
        p10_diff=np.percentile(d, 10), p90_diff=np.percentile(d, 90),
        median_ratio=np.median(o[rr] / r[rr]), ratio_of_means=o.mean() / r.mean(),
        pearson_r=np.corrcoef(o, r)[0, 1],
        spearman_r=pd.Series(o).rank().corr(pd.Series(r).rank()),
        within5=np.mean(np.abs(d) <= 5), within10=np.mean(np.abs(d) <= 10),
        ours_mean=o.mean(), ref_mean=r.mean())
    return out


def fmt(rows):
    df = pd.DataFrame(rows)
    with pd.option_context("display.width", 250, "display.max_columns", 30,
                           "display.float_format", "{:.2f}".format):
        print(df.to_string(index=False))
    return df


def read_n1(path):
    with rasterio.open(path) as src:
        a = src.read().astype("float64")
        a[a == src.nodata] = np.nan
        return a[0] / 60.0, a[1] / 60.0, src.transform


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    # --- region and regional units in EPSG:3035 ---
    admin = json.loads((P / "admin.geojson").read_text())["features"]
    region = next(shape(f["geometry"]) for f in admin
                  if f["properties"].get("admin_level") == "5"
                  and "Δυτικής Μακεδονίας" in (f["properties"].get("name") or ""))
    region = shp_transform(t4326_3035.transform, region)
    units = {}
    for f in admin:
        nm = f["properties"].get("name") or ""
        if f["properties"].get("admin_level") == "6":
            for k, v in RU.items():
                if k in nm:
                    units[v] = shp_transform(t4326_3035.transform, shape(f["geometry"]))

    # --- Eurostat 1 km grids, window over the region ---
    n1, an3, tr = read_n1(F1K["2026"])
    n1_23, _, tr23 = read_n1(F1K["2023"])
    assert tr == tr23
    minx, miny, maxx, maxy = region.bounds
    c0, c1 = int((minx - tr.c) // 1000), int((maxx - tr.c) // 1000) + 1
    r0, r1 = int((tr.f - maxy) // 1000), int((tr.f - miny) // 1000) + 1
    cols, rows = np.meshgrid(np.arange(c0, c1), np.arange(r0, r1))
    cx = tr.c + (cols + 0.5) * 1000
    cy = tr.f - (rows + 0.5) * 1000
    inreg = contains_xy(region, cx, cy)
    cols, rows, cx, cy = cols[inreg], rows[inreg], cx[inreg], cy[inreg]
    cell = pd.DataFrame(dict(
        cell_id=[f"CRS3035RES1000mN{int(y - 500)}E{int(x - 500)}" for x, y in zip(cx, cy)],
        x3035=cx, y3035=cy, col=cols, row=rows,
        eu_n1_2026=n1[rows, cols], eu_an3_2026=an3[rows, cols], eu_n1_2023=n1_23[rows, cols]))
    lon, lat = t3035_4326.transform(cx, cy)
    cell["lon"], cell["lat"] = np.round(lon, 5), np.round(lat, 5)
    cell["regional_unit"] = None
    for k, g in units.items():
        cell.loc[contains_xy(g, cx, cy), "regional_unit"] = k

    # --- our 100 m raster: cell centres -> EPSG:3035 -> 1 km cell index ---
    with rasterio.open(P / "travel_time_hospital.tif") as src:
        ours = src.read(1).astype("float64")
        otr = src.transform
        if src.nodata is not None:
            ours[ours == src.nodata] = np.nan
    R, C = np.indices(ours.shape)
    ox = otr.c + (C + 0.5) * otr.a
    oy = otr.f + (R + 0.5) * otr.e
    ex, ey = t2100_3035.transform(ox.ravel(), oy.ravel())
    ex, ey = np.asarray(ex), np.asarray(ey)
    ov = ours.ravel()

    # distance from each of our cells to the nearest road node (our off-road leg)
    rd = np.load(P / "roads.npz")
    rx, ry = t4326_2100.transform(rd["lon"], rd["lat"])
    rxy = np.unique(np.round(np.c_[rx, ry], 1), axis=0)
    droad, _ = cKDTree(rxy).query(np.c_[ox.ravel(), oy.ravel()], workers=-1)
    near = droad <= NEAR_ROAD_M

    key_c = np.floor((ex - tr.c) / 1000).astype(np.int64)
    key_r = np.floor((tr.f - ey) / 1000).astype(np.int64)
    key = key_r * 100000 + key_c
    df = pd.DataFrame(dict(key=key, t=ov, near=near, d=droad))
    df = df[np.isfinite(df.t)]
    g = df.groupby("key")
    agg = pd.DataFrame(dict(
        ours_min=g.t.min(), ours_p10=g.t.quantile(0.10), ours_median=g.t.median(),
        ours_n=g.t.size(), ours_share_near_road=g.near.mean(),
        ours_median_road_dist_m=g.d.median()))
    agg["ours_median_near_road"] = df[df.near].groupby("key").t.median()
    cell["key"] = cell.row.astype(np.int64) * 100000 + cell.col
    cell = cell.merge(agg, left_on="key", right_index=True, how="left")

    # --- Eurostat 100 m clip (optional): per-1 km min/median and 100 m pairing ---
    have100 = F100.exists()
    if have100:
        with rasterio.open(F100) as src:
            e100 = src.read(1).astype("float64")
            e100[e100 == src.nodata] = np.nan
            e100 /= 60.0
            t100 = src.transform
        ER, EC = np.indices(e100.shape)
        e100x = t100.c + (EC + 0.5) * 100
        e100y = t100.f - (ER + 0.5) * 100
        k100 = (np.floor((tr.f - e100y) / 1000).astype(np.int64) * 100000
                + np.floor((e100x - tr.c) / 1000).astype(np.int64))
        d100 = pd.DataFrame(dict(key=k100.ravel(), v=e100.ravel())).dropna()
        g100 = d100.groupby("key").v
        cell = cell.merge(pd.DataFrame(dict(eu100_min=g100.min(), eu100_median=g100.median(),
                                            eu100_n=g100.size())),
                          left_on="key", right_index=True, how="left")
        # our cells -> Eurostat 100 m cell they fall in
        ec = np.floor((ex - t100.c) / 100).astype(np.int64)
        er = np.floor((t100.f - ey) / 100).astype(np.int64)
        okk = (ec >= 0) & (er >= 0) & (ec < e100.shape[1]) & (er < e100.shape[0])
        e_at_ours = np.full(ov.shape, np.nan)
        e_at_ours[okk] = e100[er[okk], ec[okk]]
        in_reg_ours = contains_xy(region, ex, ey)

    # --- derived columns ---
    cell["diff_min"] = cell.ours_min - cell.eu_n1_2026
    cell["diff_p10"] = cell.ours_p10 - cell.eu_n1_2026
    cell["diff_median"] = cell.ours_median - cell.eu_n1_2026
    cell["eu_band"] = pd.cut(cell.eu_n1_2026, BANDS, labels=BLAB, right=False)

    # nearest Eurostat facility (EL 2023 + AL 2023, straight line) vs nearest of ours
    hosp = json.loads((P / "hospitals_curated.geojson").read_text())["features"]
    hx, hy = t4326_3035.transform([f["geometry"]["coordinates"][0] for f in hosp],
                                  [f["geometry"]["coordinates"][1] for f in hosp])
    htree = cKDTree(np.c_[hx, hy])
    fac = pd.concat([pd.read_csv(E / f"healthcare_2023_{c}.csv") for c in ("EL", "AL")],
                    ignore_index=True)
    fx, fy = t4326_3035.transform(fac.lon.values, fac.lat.values)
    fac["in_ours"] = htree.query(np.c_[fx, fy])[0] <= 500
    dfac, jfac = cKDTree(np.c_[fx, fy]).query(np.c_[cell.x3035, cell.y3035])
    cell["eu_nearest_fac"] = fac.hospital_name.values[jfac]
    cell["eu_nearest_fac_cntr"] = fac.cntr_id.values[jfac]
    cell["eu_nearest_fac_in_ours"] = fac.in_ours.values[jfac]
    cell["dist_eu_nearest_fac_km"] = dfac / 1000
    cell["dist_our_nearest_hosp_km"] = htree.query(np.c_[cell.x3035, cell.y3035])[0] / 1000
    print("Eurostat-only facilities (EL/AL 2023) within 30 km of the region:")
    fdist = np.array([region.distance(Point(a, b)) for a, b in zip(fx, fy)])
    for i in np.flatnonzero((fdist < 30000) & ~fac.in_ours.values):
        print(f"  {fac.id[i]:<10} {fac.cntr_id[i]} {fac.hospital_name[i][:55]:<55} "
              f"{str(fac.facility_type[i])[:28]:<28} {fdist[i]/1000:5.1f} km outside")

    # settlements: does the 1 km cell contain a settlement (population proxy)
    pl = json.loads((P / "places_times.geojson").read_text())["features"]
    plx, ply = t4326_3035.transform([f["geometry"]["coordinates"][0] for f in pl],
                                    [f["geometry"]["coordinates"][1] for f in pl])
    plx, ply = np.asarray(plx), np.asarray(ply)
    pkey = (np.floor((tr.f - ply) / 1000).astype(np.int64) * 100000
            + np.floor((plx - tr.c) / 1000).astype(np.int64))
    cell["n_settlements"] = cell.key.map(pd.Series(pkey).value_counts()).fillna(0).astype(int)

    # =================== reporting ===================
    v = cell.dropna(subset=["eu_n1_2026", "ours_min"])
    print(f"1 km cells with centre in region: {len(cell)}; with Eurostat value: "
          f"{cell.eu_n1_2026.notna().sum()}; compared: {len(v)}")
    print(f"Eurostat 2026 vs 2023 N1 in region: median |diff| "
          f"{np.nanmedian(np.abs(cell.eu_n1_2026 - cell.eu_n1_2023)):.2f} min, "
          f"identical cells {np.mean(np.isclose(cell.eu_n1_2026, cell.eu_n1_2023)):.1%}")

    print("\n== 1 km: ours vs Eurostat N1 2026 (minutes; diff = ours - Eurostat) ==")
    rows_ = [stats(v.ours_min.values, v.eu_n1_2026.values, "ours MIN vs EU1km"),
             stats(v.ours_p10.values, v.eu_n1_2026.values, "ours P10 vs EU1km"),
             stats(v.ours_median.values, v.eu_n1_2026.values, "ours MEDIAN vs EU1km"),
             stats(v.ours_median_near_road.values, v.eu_n1_2026.values,
                   "ours MEDIAN near-road vs EU1km"),
             stats(v.ours_min.values, v.eu_n1_2023.values, "ours MIN vs EU1km 2023")]
    if have100:
        rows_.append(stats(v.ours_min.values, v.eu100_min.values, "ours MIN vs EU100 MIN"))
        rows_.append(stats(v.ours_median.values, v.eu100_median.values,
                           "ours MEDIAN vs EU100 MEDIAN"))
    fmt(rows_)

    print("\n== by Eurostat band (ours MIN vs EU 1 km) ==")
    fmt([dict(stats(s.ours_min.values, s.eu_n1_2026.values, f"band {b}"),
              med_diff_median=np.median(s.ours_median - s.eu_n1_2026))
         for b, s in v.groupby("eu_band", observed=True)])
    print("\n== by regional unit (ours MIN vs EU 1 km) ==")
    fmt([dict(stats(s.ours_min.values, s.eu_n1_2026.values, k),
              med_diff_median=np.median(s.ours_median - s.eu_n1_2026))
         for k, s in v.groupby("regional_unit")])
    print("\n== by nearest Eurostat facility being Albanian (ours MIN vs EU 1 km) ==")
    fmt([stats(s.ours_min.values, s.eu_n1_2026.values, f"nearest EU facility in {k}")
         for k, s in v.groupby("eu_nearest_fac_cntr")])
    print("\n== settled vs unsettled 1 km cells (ours MIN vs EU 1 km) ==")
    fmt([stats(s.ours_min.values, s.eu_n1_2026.values,
               "with settlement" if k else "no settlement")
         for k, s in v.groupby(v.n_settlements > 0)])

    if have100:
        m = in_reg_ours & near & np.isfinite(e_at_ours) & np.isfinite(ov)
        print(f"\n== 100 m like-for-like: our cells within {NEAR_ROAD_M:.0f} m of a road node, "
              "vs Eurostat 100 m cell containing them ==")
        r100 = [stats(ov[m], e_at_ours[m], "100m near-road")]
        mm = in_reg_ours & np.isfinite(e_at_ours) & np.isfinite(ov)
        r100.append(stats(ov[mm], e_at_ours[mm], "100m all Eurostat-valid"))
        fmt(r100)
        print(f"  share of our in-region cells with no Eurostat 100 m value "
              f"(>1500 m from TomTom network): {np.mean(~np.isfinite(e_at_ours[in_reg_ours])):.1%}")

    # largest disagreements
    cols_show = ["cell_id", "lon", "lat", "regional_unit", "eu_n1_2026", "ours_min",
                 "ours_median", "diff_min", "ours_median_road_dist_m", "n_settlements",
                 "eu_nearest_fac_cntr", "dist_eu_nearest_fac_km", "dist_our_nearest_hosp_km"]
    print("\n== 15 cells where ours is most FASTER than Eurostat (diff_min) ==")
    print(v.nsmallest(15, "diff_min")[cols_show].round(2).to_string(index=False))
    print("\n== 15 cells where ours is most SLOWER than Eurostat (diff_min) ==")
    print(v.nlargest(15, "diff_min")[cols_show].round(2).to_string(index=False))

    # clusters of large disagreement: summarise by nearest settlement
    if len(pl):
        names = np.array([f["properties"].get("name") for f in pl])
        ptree = cKDTree(np.c_[plx, ply])
        for lab, sel in [("ours FASTER by >10 min", v.diff_min < -10),
                         ("ours SLOWER by >10 min", v.diff_min > 10)]:
            s = v[sel]
            if not len(s):
                print(f"\n{lab}: none"); continue
            _, j = ptree.query(np.c_[s.x3035, s.y3035])
            cnt = pd.Series(names[j]).value_counts().head(12)
            print(f"\n{lab}: {len(s)} cells; by regional unit "
                  f"{s.regional_unit.value_counts().to_dict()}; nearest settlement counts:")
            print("  " + ", ".join(f"{k} ({n})" for k, n in cnt.items()))

    # settlements
    pkc = np.floor((plx - tr.c) / 1000).astype(int)
    pkr = np.floor((tr.f - ply) / 1000).astype(int)
    st = pd.DataFrame(dict(name=[f["properties"].get("name") for f in pl],
                           ours=[f["properties"].get("minutes") for f in pl],
                           hosp=[f["properties"].get("hospital") for f in pl],
                           pop=[f["properties"].get("population") for f in pl],
                           eu1k=n1[pkr, pkc]))
    if have100:
        sc = np.floor((plx - t100.c) / 100).astype(int)
        sr = np.floor((t100.f - ply) / 100).astype(int)
        ok = (sc >= 0) & (sr >= 0) & (sc < e100.shape[1]) & (sr < e100.shape[0])
        st["eu100"] = np.nan
        st.loc[ok, "eu100"] = e100[sr[ok], sc[ok]]
    st["ours"] = st.ours.astype(float)
    print(f"\n== settlements ({len(st)}) ==")
    rs = [stats(st.ours.values, st.eu1k.values, "settlement vs EU 1 km")]
    if have100:
        rs.append(stats(st.ours.values, st.eu100.values, "settlement vs EU 100 m"))
    fmt(rs)
    st["d"] = st.ours - (st.eu100 if have100 else st.eu1k)
    print("settlements, ours most faster:")
    print(st.nsmallest(10, "d").round(1).to_string(index=False))
    print("settlements, ours most slower:")
    print(st.nlargest(10, "d").round(1).to_string(index=False))

    out = cell.drop(columns=["key", "col", "row"])
    out["eu_band"] = out.eu_band.astype(str)
    out.round(3).to_csv(OUT / "eurostat_check.csv", index=False)
    print(f"\nwrote {OUT / 'eurostat_check.csv'} ({len(out)} rows)")


if __name__ == "__main__":
    main()
