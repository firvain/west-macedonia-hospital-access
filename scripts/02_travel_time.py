"""Driving time to the nearest hospital for Western Macedonia.

Builds a routable graph from OSM ways, assigns speeds by road class adjusted for
curvature and gradient, runs a multi-source shortest-path search from the curated
hospital list, and writes:
  data/processed/travel_time_hospital.tif   minutes, 100 m grid, EPSG:2100
  data/processed/places_times.geojson       settlements with minutes + nearest hospital
"""
import json
from pathlib import Path

import numpy as np
import rasterio
from rasterio.merge import merge
from rasterio.transform import from_origin
from pyproj import Transformer
from scipy.ndimage import map_coordinates
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra, connected_components
from scipy.spatial import cKDTree
from shapely.geometry import shape
from shapely.ops import transform as shp_transform

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "data/processed"
CELL = 100.0            # m
WALK_KMH = 5.0          # off-road access to the nearest road
CHUNK_M = 400.0         # window for curvature / gradient

SPEED = {  # km/h, free-flow defaults by class
    "motorway": 115, "motorway_link": 60, "trunk": 85, "trunk_link": 50,
    "primary": 75, "primary_link": 45, "secondary": 65, "secondary_link": 40,
    "tertiary": 55, "tertiary_link": 35, "unclassified": 45, "residential": 30,
    "living_street": 15, "service": 20, "track": 15, "road": 30,
}
UNPAVED_CAP = 25.0
CURVE_MODEL = "legacy"     # "legacy" (author's rule) or "omoe" (Greek OMOE-X based)
GRADE_MODEL = "legacy"     # "legacy" or "none"
NOT_SETTLEMENTS = {"node/12201610513"}   # a hospital mis-tagged as place=hamlet
SNAP_CLASSES = {"primary", "secondary", "tertiary", "unclassified", "residential",
                "trunk", "primary_link", "secondary_link", "tertiary_link", "service"}

to_grid = Transformer.from_crs(4326, 2100, always_xy=True)


def load_dem():
    srcs = [rasterio.open(f) for f in sorted((ROOT / "data/raw/dem").glob("*.tif"))]
    arr, tr = merge(srcs)
    return arr[0].astype("float32"), tr


def sample_dem(dem, tr, lon, lat):
    col = (lon - tr.c) / tr.a - 0.5
    row = (lat - tr.f) / tr.e - 0.5
    return map_coordinates(dem, [row, col], order=1, mode="nearest")


def build_graph():
    d = np.load(P / "roads.npz")
    lon, lat = d["lon"], d["lat"]
    x, y = to_grid.transform(lon, lat)
    nw = len(d["way_len"])
    widx = np.repeat(np.arange(nw), d["way_len"])
    dem, tr = load_dem()
    z = sample_dem(dem, tr, lon, lat)

    valid = widx[:-1] == widx[1:]
    dx, dy = np.diff(x), np.diff(y)
    L = np.hypot(dx, dy)
    L[~valid] = 0.0
    bearing = np.arctan2(dy, dx)

    # turning angle between consecutive segments of the same way, split between them
    turn = np.zeros(len(L))
    ok = valid[1:] & valid[:-1] & (L[1:] > 2.0) & (L[:-1] > 2.0)
    dth = np.abs((np.diff(bearing) + np.pi) % (2 * np.pi) - np.pi)
    dth = np.degrees(np.where(ok, dth, 0.0))
    turn[1:] += dth / 2
    turn[:-1] += dth / 2

    struct = d["way_struct"][widx[:-1]].astype(bool)
    dz = np.where(valid & ~struct, np.diff(z), 0.0)

    # position of each segment along its way -> fixed-length chunks
    cum = np.concatenate([[0.0], np.cumsum(L)])
    starts = np.cumsum(d["way_len"]) - d["way_len"]
    pos = cum[:-1] + L / 2 - cum[starts][widx[:-1]]
    key = widx[:-1].astype(np.int64) * 8192 + (pos // CHUNK_M).astype(np.int64)
    _, inv = np.unique(key, return_inverse=True)
    cl = np.bincount(inv, L)
    cl_safe = np.maximum(cl, 1.0)
    tort = (np.bincount(inv, turn) / (cl_safe / 1000.0))[inv]          # deg per km
    grade = (np.abs(np.bincount(inv, dz)) / cl_safe)[inv]
    # very short chunks give unstable ratios
    short = cl[inv] < 150.0
    tort[short] = np.minimum(tort[short], 300.0)
    grade[short] = 0.0

    cls = d["way_class"]
    base = np.array([SPEED[c] for c in cls], dtype=float)
    ms = d["way_maxspeed"].astype(float)
    v0 = np.where(np.isfinite(ms) & (ms >= 10), np.minimum(ms, base * 1.2), base)
    v0 = np.where(d["way_unpaved"] == 1, np.minimum(v0, UNPAVED_CAP), v0)
    is_mw = np.isin(cls, ["motorway", "motorway_link"])

    v = v0[widx[:-1]]
    if CURVE_MODEL == "omoe":
        # Greek design guideline OMOE-X eq. 3-1 (V85 vs curvature change rate), converted
        # from gon/km to deg/km and from V85 to mean speed (x0.9).
        v_curve = 9.0e5 / (10150.1 + 9.477 * tort)
    else:
        v_curve = 110.0 / (1.0 + tort / 300.0)
    if GRADE_MODEL == "legacy":
        slope_f = np.clip(1.0 - 2.5 * np.maximum(0.0, grade - 0.03), 0.6, 1.0)
    else:
        slope_f = np.ones_like(grade)
    adj = np.minimum(v, v_curve) * slope_f
    v = np.where(is_mw[widx[:-1]], v, np.maximum(adj, 8.0))
    t = L / (v / 3.6)                                                   # seconds

    ids, nidx = np.unique(d["node_ids"], return_inverse=True)
    n = len(ids)
    nx = np.zeros(n); ny = np.zeros(n)
    nx[nidx] = x; ny[nidx] = y
    a, b = nidx[:-1][valid], nidx[1:][valid]
    tt = t[valid]
    ow = d["way_oneway"][widx[:-1]][valid]
    # Reversed graph: an edge r->s here means you can drive s->r, so a search
    # started at a hospital yields time *to* the hospital.
    fwd = ow >= 0   # drivable a->b  => reversed edge b->a
    bwd = ow <= 0   # drivable b->a  => reversed edge a->b
    src = np.concatenate([b[fwd], a[bwd]])
    dst = np.concatenate([a[fwd], b[bwd]])
    w = np.concatenate([tt[fwd], tt[bwd]])
    keep = src != dst
    src, dst, w = src[keep], dst[keep], np.maximum(w[keep], 0.01)
    k = src.astype(np.int64) * n + dst
    order = np.lexsort((w, k))
    k, src, dst, w = k[order], src[order], dst[order], w[order]
    first = np.concatenate([[True], k[1:] != k[:-1]])                   # min of duplicates
    G = csr_matrix((w[first], (src[first], dst[first])), shape=(n, n))

    snap_ok = np.zeros(n, bool)
    snap_ok[nidx[np.isin(cls, list(SNAP_CLASSES))[widx]]] = True
    ncomp, lab = connected_components(G, directed=True, connection="weak")
    main = lab == np.bincount(lab).argmax()
    print(f"graph: {n:,} nodes, {G.nnz:,} edges, main component {main.mean():.1%}")
    seg_stats = dict(km=L.sum() / 1000, mean_v=(L.sum() / t[valid].sum()) * 3.6)
    print(f"network {seg_stats['km']:,.0f} km, length-weighted mean speed {seg_stats['mean_v']:.0f} km/h")
    # Nodes that exist only on motorways, bridges or tunnels cannot be reached from
    # the surrounding land, so they must not lend their time to nearby cells.
    joinable = ~is_mw & (d["way_struct"] == 0)
    access_ok = np.zeros(n, bool)
    access_ok[nidx[joinable[widx]]] = True
    return G, nx, ny, snap_ok & main, access_ok


def main():
    G, nx, ny, snap_ok, access_ok = build_graph()

    hosp = json.loads((P / "hospitals_curated.geojson").read_text())["features"]
    hx, hy = to_grid.transform([f["geometry"]["coordinates"][0] for f in hosp],
                               [f["geometry"]["coordinates"][1] for f in hosp])
    cand = np.flatnonzero(snap_ok)
    tree = cKDTree(np.c_[nx[cand], ny[cand]])
    dist, j = tree.query(np.c_[hx, hy])
    hnodes = cand[j]
    for f, dd in zip(hosp, dist):
        print(f"  hospital {f['properties']['label']:<28} snap {dd:5.0f} m")

    tsec, _, source = dijkstra(G, directed=True, indices=hnodes, min_only=True,
                               return_predecessors=True)
    tmin = tsec / 60.0
    node_to_h = {int(nd): i for i, nd in enumerate(hnodes)}

    reach = np.flatnonzero(np.isfinite(tmin) & access_ok)
    rtree = cKDTree(np.c_[nx[reach], ny[reach]])

    def lookup(px, py, k=6):
        dd, jj = rtree.query(np.c_[px, py], k=k)
        tot = tmin[reach][jj] + dd / (WALK_KMH / 3.6) / 60.0
        best = tot.argmin(axis=1)
        r = np.arange(len(px))
        return tot[r, best], reach[jj[r, best]], dd[r, best]

    # --- raster over the region ---
    admin = json.loads((P / "admin.geojson").read_text())["features"]
    region = next(shape(f["geometry"]) for f in admin
                  if f["properties"].get("admin_level") == "5"
                  and "Δυτικής Μακεδονίας" in f["properties"].get("name", ""))
    region_g = shp_transform(to_grid.transform, region)
    minx, miny, maxx, maxy = region_g.buffer(8000).bounds
    minx, miny = np.floor(minx / CELL) * CELL, np.floor(miny / CELL) * CELL
    cols = int(np.ceil((maxx - minx) / CELL)); rows = int(np.ceil((maxy - miny) / CELL))
    gx = minx + (np.arange(cols) + 0.5) * CELL
    gy = miny + rows * CELL - (np.arange(rows) + 0.5) * CELL
    GX, GY = np.meshgrid(gx, gy)
    tot, _, _ = lookup(GX.ravel(), GY.ravel())
    surf = tot.reshape(rows, cols).astype("float32")
    with rasterio.open(P / "travel_time_hospital.tif", "w", driver="GTiff", height=rows,
                       width=cols, count=1, dtype="float32", crs="EPSG:2100",
                       transform=from_origin(minx, miny + rows * CELL, CELL, CELL),
                       compress="deflate") as dst:
        dst.write(surf, 1)
    print(f"raster {cols}x{rows}")

    # --- settlements ---
    places = json.loads((P / "places.geojson").read_text())["features"]
    px, py = to_grid.transform([f["geometry"]["coordinates"][0] for f in places],
                               [f["geometry"]["coordinates"][1] for f in places])
    ptot, pnode, pd = lookup(np.array(px), np.array(py))
    from shapely.geometry import Point
    from shapely.prepared import prep
    rp = prep(region_g)
    out = []
    for f, t_, nd, d_, X, Y in zip(places, ptot, pnode, pd, px, py):
        if f["properties"]["osm"] in NOT_SETTLEMENTS or not rp.contains(Point(X, Y)):
            continue
        h = node_to_h.get(int(source[nd]), -1)
        f["properties"].update(minutes=round(float(t_), 1), snap_m=round(float(d_)),
                               hospital=hosp[h]["properties"]["label"] if h >= 0 else None)
        out.append(f)
    (P / "places_times.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": out}, ensure_ascii=False))
    print(f"places in region: {len(out)}")

    # --- ELSTAT census settlements (official locations and 2021 population) ---
    sett = json.loads((P / "settlements_elstat.geojson").read_text())["features"]
    sx, sy = to_grid.transform([f["geometry"]["coordinates"][0] for f in sett],
                               [f["geometry"]["coordinates"][1] for f in sett])
    stot, snode, sd = lookup(np.array(sx), np.array(sy))
    for f, t_, nd, d_ in zip(sett, stot, snode, sd):
        h = node_to_h.get(int(source[nd]), -1)
        f["properties"].update(minutes=round(float(t_), 1), snap_m=round(float(d_)),
                               hospital=hosp[h]["properties"]["label"] if h >= 0 else None)
    (P / "settlements_times.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": sett}, ensure_ascii=False))
    print(f"ELSTAT settlements: {len(sett)}")


if __name__ == "__main__":
    main()
