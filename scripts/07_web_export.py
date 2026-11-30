"""Web export for the interactive map ("roads to the hospital").

Rebuilds the model of 02_travel_time.py (imported, not copied: graph, speeds and the
multi-source Dijkstra come from that module; only the hospital snap and the
settlement lookup are re-run here, and checked against settlements_times.geojson),
keeps the shortest-path tree, pushes every settlement's residents down it towards the
hospital, and writes compact WGS84 GeoJSON plus a data contract to docs/data/:

  flows.geojson        merged route tree, width = residents, per-vertex minutes
  settlements.geojson  ELSTAT 2021 settlements with minutes, band, Latin names
  hospitals.geojson    hospitals with catchment statistics
  region.geojson, units.geojson, lakes.geojson
  isolines.geojson     30- and 60-minute lines, one set per hospital, inside the area it serves
  summary.json         totals, bands, cumulative curve, per-unit stats, sources
  README.md            the data contract

No existing file under data/ is modified.
"""
import importlib.util
import json
import math
import unicodedata
from collections import defaultdict
from datetime import date
from pathlib import Path

import numpy as np
import rasterio
import rasterio.features
import shapely
from pyproj import Transformer
from scipy import ndimage
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree
from shapely.geometry import mapping, shape

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "data/processed"
OUT = ROOT / "docs/data"

spec = importlib.util.spec_from_file_location("travel_time", ROOT / "scripts/02_travel_time.py")
tt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tt)

to_grid = tt.to_grid
to_wgs = Transformer.from_crs(2100, 4326, always_xy=True)

MAX_SPAN = 2.0          # minutes of travel time per flow feature (target)
DENSIFY_DT = 0.25       # minutes; long edges get interpolated vertices before splitting
FLOW_TOL = 10.0         # m, Douglas-Peucker tolerance for flow chains (EPSG:2100)
POLY_TOL = 50.0         # m, region / units; also the lake outlines used to clip isolines
LAKE_TOL = 5.0          # m, exported lake outlines (50 m drew Lake Kastoria over Kastoria town)
LAKE_ND = 6             # decimals for exported lake coordinates (about 0.1 m)
ISO_TOL = 70.0          # m, isolines
ISO_MINUTES = [30, 60]  # isolines exported per hospital
ISO_MIN_LEN = 1000.0    # m, shorter isoline pieces are dropped
ISO_SPECK = 400         # cells of 25 m (25 ha): smaller islands/holes of the "within" mask are merged away
BAND_BREAKS = [15, 30, 45, 60]
BAND_LABELS = ["under 15 min", "15-30 min", "30-45 min", "45-60 min", "over 60 min"]
UNIT_EN = {"Κοζανης": "Kozani", "Γρεβενων": "Grevena", "Καστοριας": "Kastoria", "Φλωρινας": "Florina"}
UNIT_ADMIN = {"Kozani": "Κοζάνης", "Kastoria": "Καστοριάς", "Florina": "Φλώρινας", "Grevena": "Γρεβενών"}
# ELSTAT gives municipalities in the unaccented genitive; nominative names for display
MUNI_NOM = {"Κοζανης": "Κοζάνη", "Γρεβενων": "Γρεβενά", "Βοϊου": "Βόιο", "Καστοριας": "Καστοριά",
            "Φλωρινας": "Φλώρινα", "Αργους Ορεστικου": "Άργος Ορεστικό", "Εορδαιας": "Εορδαία",
            "Αμυνταιου": "Αμύνταιο", "Σερβιων": "Σέρβια", "Νεστοριου": "Νεστόριο",
            "Πρεσπων": "Πρέσπες", "Δεσκατης": "Δεσκάτη", "Βελβεντου": "Βελβεντό"}

SOURCES = [
    {"name": "© OpenStreetMap contributors",
     "licence": "Open Database License (ODbL) 1.0",
     "url": "https://www.openstreetmap.org/copyright",
     "use": "road network, hospitals, administrative boundaries, lakes"},
    {"name": "Hellenic Statistical Authority (ELSTAT), 2021 Population-Housing Census",
     "licence": "Free reuse with attribution (ELSTAT copyright and reuse policy). "
                "Data were processed by the author; ELSTAT bears no responsibility for the result.",
     "url": "https://www.statistics.gr/en/2021-census-pop-hous",
     "use": "settlement locations and permanent population 2021"},
    {"name": "Copernicus DEM GLO-90",
     "licence": "Copernicus DEM licence, free use with attribution: produced using Copernicus "
                "WorldDEM-90 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 "
                "provided under COPERNICUS by the European Union and ESA; all rights reserved",
     "url": "https://spacedata.copernicus.eu/collections/copernicus-digital-elevation-model",
     "use": "gradients for the road speed model"},
]


# ---------------------------------------------------------------- transliteration
_MAP = {"α": "a", "β": "v", "γ": "g", "δ": "d", "ε": "e", "ζ": "z", "η": "i", "θ": "th",
        "ι": "i", "κ": "k", "λ": "l", "μ": "m", "ν": "n", "ξ": "x", "ο": "o", "π": "p",
        "ρ": "r", "σ": "s", "ς": "s", "τ": "t", "υ": "y", "φ": "f", "χ": "ch", "ψ": "ps",
        "ω": "o"}
_VOWELS = set("αεηιουω")
_VOICED = set("βγδζλμνρ")
_DIGRAPH = {"ου": "ou", "αι": "ai", "ει": "ei", "οι": "oi", "υι": "yi",
            "γγ": "ng", "γκ": "gk", "γξ": "nx", "γχ": "nch"}


def _decompose(text):
    """-> list of (base lowercase char or original char, is_upper, has_diaeresis)."""
    out = []
    for ch in unicodedata.normalize("NFD", text):
        if unicodedata.combining(ch):
            if ch == "̈" and out:
                out[-1][2] = True
            continue                                   # tonos and other accents dropped
        out.append([ch.lower(), ch != ch.lower(), False])
    return out


def translit(text):
    """ELOT 743 / ISO 843 transcription (the form used on Greek road signs and passports)."""
    c = _decompose(text)
    n = len(c)
    greek = lambda k: 0 <= k < n and c[k][0] in _MAP
    res = []
    i = 0
    while i < n:
        b, up, _ = c[i]
        if b not in _MAP:
            res.append(c[i][0].upper() if up else c[i][0])
            i += 1
            continue
        nxt = c[i + 1][0] if i + 1 < n else ""
        nxt_plain = i + 1 < n and not c[i + 1][2]      # diaeresis on 2nd letter breaks a digraph
        start = not greek(i - 1)
        step, s = 1, None
        if b in "αεη" and nxt == "υ" and nxt_plain:
            after = c[i + 2][0] if i + 2 < n else ""
            s = _MAP[b] + ("v" if (after in _VOICED or after in _VOWELS) else "f")
            step = 2
        elif b + nxt in _DIGRAPH and nxt_plain:
            s, step = _DIGRAPH[b + nxt], 2
        elif b == "μ" and nxt == "π":
            s, step = ("b" if start else "mp"), 2
        elif b == "ν" and nxt == "τ":
            s, step = ("d" if start else "nt"), 2
        else:
            s = _MAP[b]
        if up:
            all_caps = greek(i + 1) and c[i + 1][1]
            s = s.upper() if all_caps else s[0].upper() + s[1:]
        res.append(s)
        i += step
    return "".join(res)


for g, l in [("Κοζάνη", "Kozani"), ("Πτολεμαΐδα", "Ptolemaida"), ("Γρεβενά", "Grevena"),
             ("Άργος Ορεστικόν", "Argos Orestikon"), ("Ψαράδες", "Psarades"),
             ("Αμύνταιον", "Amyntaion"), ("Ευαγγελισμός", "Evangelismos"), ("Μπούρμπουλη", "Bourmpouli"),
             ("Ντόλιανη", "Doliani"), ("Αυγή", "Avgi"), ("Ευκαρπία", "Efkarpia"), ("Βόιο", "Voio"),
             ("Θεσσαλονίκη", "Thessaloniki"), ("Χαλκιδική", "Chalkidiki"), ("Αγκίστρι", "Agkistri")]:
    assert translit(g) == l, (g, translit(g), l)


# ---------------------------------------------------------------- geometry helpers
def rnd(obj, nd=5):
    if isinstance(obj, (list, tuple)):
        return [rnd(o, nd) for o in obj]
    return round(float(obj), nd)


def to_wgs_geom(g):
    return shapely.transform(g, lambda c: np.column_stack(to_wgs.transform(c[:, 0], c[:, 1])))


def to_grid_geom(g):
    return shapely.transform(g, lambda c: np.column_stack(to_grid.transform(c[:, 0], c[:, 1])))


def poly_out(g_grid, nd=5):
    """EPSG:2100 polygon -> valid WGS84 polygon on a 10**-nd degree grid."""
    g = shapely.set_precision(to_wgs_geom(g_grid), 10.0 ** -nd)
    g = shapely.make_valid(g) if not g.is_valid else g
    if g.geom_type == "GeometryCollection":
        g = shapely.union_all([p for p in g.geoms if p.geom_type in ("Polygon", "MultiPolygon")])
    return g


def write_fc(name, feats):
    fc = {"type": "FeatureCollection", "features": feats}
    path = OUT / name
    path.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return path


def feat(geom_dict, props):
    return {"type": "Feature", "geometry": geom_dict, "properties": props}


def geom_json(g, nd=5):
    m = mapping(g)
    return {"type": m["type"], "coordinates": rnd(m["coordinates"], nd)}


def dp_keep(x, y, tol):
    """Douglas-Peucker; returns a mask of kept vertices (end vertices always kept)."""
    n = len(x)
    keep = np.zeros(n, bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        xs, ys = x[i + 1:j], y[i + 1:j]
        dx, dy = x[j] - x[i], y[j] - y[i]
        L = math.hypot(dx, dy)
        d = (np.hypot(xs - x[i], ys - y[i]) if L == 0
             else np.abs(dx * (ys - y[i]) - dy * (xs - x[i])) / L)
        k = int(np.argmax(d))
        if d[k] > tol:
            m = i + 1 + k
            keep[m] = True
            stack += [(i, m), (m, j)]
    return keep


# ---------------------------------------------------------------- model
def rebuild_model():
    G, nx, ny, snap_ok, access_ok = tt.build_graph()
    hosp = json.loads((P / "hospitals_curated.geojson").read_text())["features"]
    hx, hy = to_grid.transform([f["geometry"]["coordinates"][0] for f in hosp],
                               [f["geometry"]["coordinates"][1] for f in hosp])
    cand = np.flatnonzero(snap_ok)
    hdist, j = cKDTree(np.c_[nx[cand], ny[cand]]).query(np.c_[hx, hy])
    hnodes = cand[j]
    assert len(set(hnodes.tolist())) == len(hnodes), "two hospitals share a road node"
    tsec, pred, source = dijkstra(G, directed=True, indices=hnodes, min_only=True,
                                  return_predecessors=True)
    tmin = tsec / 60.0
    reach = np.flatnonzero(np.isfinite(tmin) & access_ok)
    rtree = cKDTree(np.c_[nx[reach], ny[reach]])

    def lookup(px, py, k=6):                     # identical to 02_travel_time.main.lookup
        dd, jj = rtree.query(np.c_[px, py], k=k)
        tot = tmin[reach][jj] + dd / (tt.WALK_KMH / 3.6) / 60.0
        best = tot.argmin(axis=1)
        r = np.arange(len(px))
        return tot[r, best], reach[jj[r, best]], dd[r, best]

    return dict(G=G, nx=nx, ny=ny, hosp=hosp, hnodes=hnodes, hdist=hdist, tmin=tmin,
                pred=pred, source=source, lookup=lookup)


def edge_classes(n):
    """Sorted (key, class) arrays for undirected node pairs, key = min*n + max."""
    d = np.load(P / "roads.npz")
    _, nidx = np.unique(d["node_ids"], return_inverse=True)
    widx = np.repeat(np.arange(len(d["way_len"])), d["way_len"])
    valid = widx[:-1] == widx[1:]
    a, b = nidx[:-1][valid], nidx[1:][valid]
    key = np.minimum(a, b).astype(np.int64) * n + np.maximum(a, b)
    cls = d["way_class"][widx[:-1][valid]]
    o = np.argsort(key, kind="stable")
    return key[o], cls[o]


# ---------------------------------------------------------------- flows
def build_flows(M, sett):
    nx, ny, tmin, pred, source = M["nx"], M["ny"], M["tmin"], M["pred"], M["source"]
    n = len(nx)
    labels = [h["properties"]["label"] for h in M["hosp"]]
    node_to_h = {int(nd): i for i, nd in enumerate(M["hnodes"])}

    sx, sy = to_grid.transform([f["geometry"]["coordinates"][0] for f in sett],
                               [f["geometry"]["coordinates"][1] for f in sett])
    sx, sy = np.asarray(sx), np.asarray(sy)
    stot, snode, sdist = M["lookup"](sx, sy)
    pop = np.array([f["properties"]["population"] for f in sett], dtype=np.int64)
    given = np.array([f["properties"]["minutes"] for f in sett])
    diff = np.abs(np.round(stot, 1) - given)
    s_h = [labels[node_to_h[int(source[nd])]] for nd in snode]
    same_h = sum(a == f["properties"]["hospital"] for a, f in zip(s_h, sett))
    checks = {"settlements": len(sett), "minutes_max_abs_diff": float(diff.max()),
              "minutes_within_0.1": int((diff <= 0.1 + 1e-9).sum()), "hospital_match": same_h}
    assert diff.max() <= 0.1 + 1e-9 and same_h == len(sett), checks

    # residents deposited at each route node, then pushed down the tree
    has = pop > 0
    dep = defaultdict(int)
    for nd, p in zip(snode[has], pop[has]):
        dep[int(nd)] += int(p)
    used = set()
    for s in dep:
        u = s
        while u >= 0 and u not in used:
            used.add(u)
            u = int(pred[u])
    U = np.fromiter(used, dtype=np.int64)
    order = U[np.argsort(-tmin[U], kind="stable")]
    cnt = defaultdict(int, dep)
    nchild = defaultdict(int)
    for u in order:
        p = int(pred[u])
        if p >= 0:
            cnt[p] += cnt[int(u)]
            nchild[p] += 1
    is_h = lambda u: pred[u] < 0

    # chain heads: edges u->pred[u] whose upstream node is not a pass-through node
    heads = [int(u) for u in order if not is_h(u) and not (nchild[int(u)] == 1 and dep.get(int(u), 0) == 0)]
    ekey, ecls = edge_classes(n)

    feats, internal = [], []

    def emit(xs, ys, ts, cls_e, people, hlab, extra, nodes_end):
        """xs, ys, ts along one chain (upstream -> downstream); cls_e per edge."""
        # densify long edges so that a time split can fall near any target
        X, Y, T, C = [xs[:1]], [ys[:1]], [ts[:1]], []
        for i in range(len(xs) - 1):
            k = max(1, math.ceil((ts[i] - ts[i + 1]) / DENSIFY_DT - 1e-9))
            f = np.arange(1, k + 1) / k
            X.append(xs[i] + f * (xs[i + 1] - xs[i])); Y.append(ys[i] + f * (ys[i + 1] - ys[i]))
            T.append(ts[i] + f * (ts[i + 1] - ts[i])); C += [cls_e[i]] * k
        X, Y, T = np.concatenate(X), np.concatenate(Y), np.concatenate(T)
        span = T[0] - T[-1]
        k = max(1, math.ceil(span / MAX_SPAN - 1e-9))
        cuts = [0]
        for q in range(1, k):
            j = int(np.argmin(np.abs(T - (T[0] - span * q / k))))
            if cuts[-1] < j < len(T) - 1:
                cuts.append(j)
        cuts.append(len(T) - 1)
        for a, b in zip(cuts[:-1], cuts[1:]):
            x, y, t = X[a:b + 1], Y[a:b + 1], T[a:b + 1]
            seglen = np.hypot(np.diff(x), np.diff(y))
            w = defaultdict(float)
            for c, L in zip(C[a:b], seglen):
                w[c] += L
            cls = max(w, key=w.get) if w else C[a]
            keep = dp_keep(x, y, FLOW_TOL)
            lon, lat = to_wgs.transform(x[keep], y[keep])
            coords = [[round(float(o), 5), round(float(l), 5)] for o, l in zip(lon, lat)]
            m = [round(float(v), 1) for v in t[keep]]
            # drop interior vertices that collapse onto their predecessor after rounding
            ck, mk = [coords[0]], [m[0]]
            for c_, m_ in zip(coords[1:-1], m[1:-1]):
                if c_ != ck[-1]:
                    ck.append(c_); mk.append(m_)
            ck.append(coords[-1]); mk.append(m[-1])
            props = {"people": int(people), "t0": mk[-1], "t1": mk[0], "hospital": hlab,
                     "m": mk, "cls": cls}
            props.update(extra)
            feats.append(feat({"type": "LineString", "coordinates": ck}, props))
            internal.append({"down_node": nodes_end if b == len(T) - 1 else None})

    for h in heads:
        path = [h, int(pred[h])]
        w = path[-1]
        while not is_h(w) and nchild[w] == 1 and dep.get(w, 0) == 0:
            w = int(pred[w])
            path.append(w)
        path = np.array(path)
        a, b = path[:-1], path[1:]
        key = np.minimum(a, b).astype(np.int64) * n + np.maximum(a, b)
        pos = np.clip(np.searchsorted(ekey, key), 0, len(ekey) - 1)
        assert (ekey[pos] == key).all()
        emit(nx[path], ny[path], tmin[path], list(ecls[pos]), cnt[h],
             labels[node_to_h[int(source[h])]], {}, int(path[-1]))

    # walking legs settlement -> route node
    n_access_skipped = 0
    for i in np.flatnonzero(has):
        nd = int(snode[i])
        if sdist[i] == 0:                     # settlement exactly on its node: no leg needed
            n_access_skipped += 1
            continue
        emit(np.array([sx[i], nx[nd]]), np.array([sy[i], ny[nd]]), np.array([stot[i], tmin[nd]]),
             ["access"], pop[i], s_h[i], {"cls": "access", "code": sett[i]["properties"]["code"]}, nd)

    feats.sort(key=lambda f: (f["properties"]["t0"], -f["properties"]["people"]))

    # ---- checks
    hpop = defaultdict(int)
    for f, h in zip(sett, s_h):
        hpop[h] += f["properties"]["population"]
    arrive_tree = {labels[i]: int(sum(cnt[int(c)] for c in order if pred[c] == hn) + dep.get(int(hn), 0))
                   for i, hn in enumerate(M["hnodes"])}
    hcoord = {}
    for i, hn in enumerate(M["hnodes"]):
        lo, la = to_wgs.transform(nx[hn], ny[hn])
        hcoord[labels[i]] = [round(lo, 5), round(la, 5)]
    arrive_feat = defaultdict(int)
    for f in feats:
        if f["geometry"]["coordinates"][-1] == hcoord[f["properties"]["hospital"]]:
            arrive_feat[f["properties"]["hospital"]] += f["properties"]["people"]
    per_h = {l: {"assigned": int(hpop.get(l, 0)), "arriving_tree": arrive_tree[l],
                 "arriving_features": int(arrive_feat.get(l, 0))} for l in labels}
    checks["per_hospital"] = per_h
    checks["per_hospital_ok"] = all(v["assigned"] == v["arriving_tree"] == v["arriving_features"]
                                    for v in per_h.values())
    checks["grand_total_arriving"] = int(sum(v["arriving_features"] for v in per_h.values()))
    checks["population_with_route"] = int(pop[has].sum())
    spans = [f["properties"]["t1"] - f["properties"]["t0"] for f in feats]
    checks["max_span"] = round(max(spans), 2)
    checks["features_span_gt_2.5"] = int(sum(s > 2.5 + 1e-9 for s in spans))
    checks["features_span_gt_2.0"] = int(sum(s > 2.0 + 1e-9 for s in spans))
    down = {tuple(f["geometry"]["coordinates"][-1]) for f in feats}
    spts = {tuple(rnd(f["geometry"]["coordinates"])) for f in sett}
    dangling = [f for f in feats if tuple(f["geometry"]["coordinates"][0]) not in down
                and tuple(f["geometry"]["coordinates"][0]) not in spts]
    checks["dangling_upstream_ends"] = len(dangling)
    checks["m_monotone"] = all(all(a >= b for a, b in zip(f["properties"]["m"], f["properties"]["m"][1:]))
                               for f in feats)
    checks["m_len_ok"] = all(len(f["properties"]["m"]) == len(f["geometry"]["coordinates"]) for f in feats)
    checks["access_skipped_zero_length"] = n_access_skipped
    checks["tree_nodes"] = len(used)
    checks["chains_before_time_split"] = len(heads)

    sres = dict(stot=stot, snode=snode, sdist=sdist, s_h=s_h, hcoord=hcoord)
    return feats, checks, sres


# ---------------------------------------------------------------- polygons
def build_polygons():
    admin = json.loads((P / "admin.geojson").read_text())["features"]
    region_osm = to_grid_geom(next(shape(f["geometry"]) for f in admin
                                   if f["properties"].get("admin_level") == "5"
                                   and "Δυτικής Μακεδονίας" in f["properties"].get("name", "")))
    units = {}
    for en, gr in UNIT_ADMIN.items():
        units[en] = to_grid_geom(next(shape(f["geometry"]) for f in admin
                                      if f["properties"].get("admin_level") == "6"
                                      and gr in f["properties"].get("name", "")))
    names = list(units)
    geoms = shapely.make_valid(np.array([units[k] for k in names]))
    cov_valid = bool(shapely.coverage_is_valid(geoms))
    simp = shapely.coverage_simplify(geoms, POLY_TOL)
    units_s = {k: g for k, g in zip(names, simp)}
    region_s = shapely.coverage_union_all(simp)
    info = {"units_coverage_valid": cov_valid,
            "region_vs_osm_symdiff_km2": round(region_s.symmetric_difference(region_osm).area / 1e6, 3),
            "region_km2": round(region_s.area / 1e6, 1)}

    water = json.loads((P / "water.geojson").read_text())["features"]
    bx = shapely.box(*region_osm.bounds).buffer(10000, join_style="mitre")
    lakes = []        # (outline simplified by POLY_TOL, outline simplified by LAKE_TOL, properties)
    for f in water:
        g = to_grid_geom(shapely.make_valid(shape(f["geometry"])))
        if not g.intersects(bx):
            continue
        coarse = g.simplify(POLY_TOL, preserve_topology=True)
        if coarse.is_empty or coarse.area < 1:
            continue
        lakes.append((coarse, g.simplify(LAKE_TOL, preserve_topology=True), f["properties"]))
    return region_s, units_s, lakes, info


def build_isolines(M, region_s, lakes_union):
    """30- and 60-minute lines of the travel-time surface, split by the hospital each
    raster cell is nearest to (assigned exactly as in 02_travel_time: the cell's best road
    node by M["lookup"], then that node's Dijkstra `source`)."""
    with rasterio.open(P / "travel_time_hospital.tif") as src:
        a = src.read(1).astype("float64")
        tr = src.transform
    rows, cols = a.shape
    cx = tr.c + (np.arange(cols) + 0.5) * tr.a
    cy = tr.f + (np.arange(rows) + 0.5) * tr.e
    GX, GY = np.meshgrid(cx, cy)
    tot, node, _ = M["lookup"](GX.ravel(), GY.ravel())
    raster_check = float(np.abs(tot.reshape(rows, cols).astype("float32") - a).max())
    hmap = np.full(len(M["nx"]), -1, dtype=np.int16)
    hmap[M["hnodes"]] = np.arange(len(M["hnodes"]))
    H = hmap[M["source"][node]].reshape(rows, cols)
    assert (H >= 0).all()

    # the same smoothing as the old isochrone bands: 3x3 median, Gaussian 100 m, 25 m grid
    s = ndimage.median_filter(a, size=3, mode="nearest")
    s = ndimage.gaussian_filter(s, sigma=1.0, mode="nearest")
    Z = 4
    s = ndimage.zoom(s, Z, order=1, mode="nearest", grid_mode=True)
    tr4 = tr * tr.scale(1 / Z, 1 / Z)

    # area served by each hospital (100 m cells), small enclaves merged into neighbours
    Hs = rasterio.features.sieve(H.astype(np.int16), size=100, connectivity=8)
    terr = defaultdict(list)
    for gj, v in rasterio.features.shapes(Hs, transform=tr, connectivity=8):
        terr[int(v)].append(shape(gj))
    terr = {h: shapely.union_all(g) for h, g in terr.items()}

    labels = [h["properties"]["label"] for h in M["hosp"]]
    keep_area = region_s.difference(lakes_union)
    out, info = [], {"raster_lookup_max_abs_diff": round(raster_check, 4)}
    for m in ISO_MINUTES:
        within = (s <= m).astype(np.uint8)
        within = rasterio.features.sieve(within, size=ISO_SPECK, connectivity=8)
        polys = [shape(gj) for gj, v in rasterio.features.shapes(within, transform=tr4, connectivity=8) if v == 1]
        P_m = shapely.union_all(polys)
        P_m = P_m.buffer(40, quad_segs=2).buffer(-40, quad_segs=2)        # round the 25 m stair steps
        P_m = P_m.simplify(ISO_TOL, preserve_topology=True)
        edge = P_m.boundary
        for h, lab in enumerate(labels):
            if h not in terr:
                continue
            g = edge.intersection(terr[h]).intersection(keep_area)
            lines = [p for p in shapely.get_parts(g) if p.geom_type == "LineString"]
            if lines:
                g = shapely.line_merge(shapely.union_all(lines))
            parts = [p for p in shapely.get_parts(g) if p.geom_type == "LineString" and p.length >= ISO_MIN_LEN]
            info[f"isoline_{lab}_{m}_km"] = round(sum(p.length for p in parts) / 1000, 1)
            if parts:
                out.append((lab, m, shapely.MultiLineString(parts)))
    return out, info


# ---------------------------------------------------------------- main
def main():
    OUT.mkdir(parents=True, exist_ok=True)
    sett = json.loads((P / "settlements_times.geojson").read_text())["features"]
    M = rebuild_model()
    flows, checks, sres = build_flows(M, sett)
    write_fc("flows.geojson", flows)

    # ---- settlements
    sfe = []
    for f in sett:
        p = f["properties"]
        band = int(np.digitize(p["minutes"], BAND_BREAKS, right=True))   # 30.0 min counts as "within 30"
        sfe.append(feat({"type": "Point", "coordinates": rnd(f["geometry"]["coordinates"])}, {
            "code": p["code"], "name": p["name"], "name_latin": translit(p["name"]),
            "population": int(p["population"]), "minutes": p["minutes"], "hospital": p["hospital"],
            "municipality": MUNI_NOM[p["municipality"]],
            "municipality_latin": translit(MUNI_NOM[p["municipality"]]),
            "unit": UNIT_EN[p["regional_unit"]], "band": band}))
    sfe.sort(key=lambda f: -f["properties"]["population"])          # big circles first
    write_fc("settlements.geojson", sfe)

    pop = np.array([f["properties"]["population"] for f in sfe])
    mins = np.array([f["properties"]["minutes"] for f in sfe])
    bandv = np.array([f["properties"]["band"] for f in sfe])
    unitv = np.array([f["properties"]["unit"] for f in sfe])
    hospv = np.array([f["properties"]["hospital"] for f in sfe])

    # ---- hospitals
    assert all(h["properties"]["in_region"] for h in M["hosp"]), \
        "README text assumes every destination hospital is inside the region; update it"
    hfe = []
    for i, h in enumerate(M["hosp"]):
        lab = h["properties"]["label"]
        sel = hospv == lab
        res = int(pop[sel].sum())
        hfe.append(feat({"type": "Point", "coordinates": rnd(h["geometry"]["coordinates"])}, {
            "label": lab, "name": h["properties"]["name"], "in_region": bool(h["properties"]["in_region"]),
            "residents": res, "settlements": int(sel.sum()),
            "settlements_inhabited": int((sel & (pop > 0)).sum()),
            "mean_minutes": round(float((pop[sel] * mins[sel]).sum() / res), 1) if res else None,
            "node": sres["hcoord"][lab], "snap_m": int(round(float(M["hdist"][i])))}))
    write_fc("hospitals.geojson", hfe)

    # ---- polygons
    region_s, units_s, lakes, pinfo = build_polygons()
    region_w = poly_out(region_s)
    write_fc("region.geojson", [feat(geom_json(region_w), {"name": "Western Macedonia",
                                                             "name_gr": "Περιφέρεια Δυτικής Μακεδονίας"})])
    write_fc("units.geojson", [feat(geom_json(poly_out(g)), {"unit": k, "population": int(pop[unitv == k].sum())})
                               for k, g in units_s.items()])
    lfe = []
    for _, g, p in lakes:
        lfe.append(feat(geom_json(poly_out(g, LAKE_ND), LAKE_ND),
                        {"name": p.get("name"), "name_en": p.get("name:en"), "water": p.get("water")}))
    write_fc("lakes.geojson", lfe)
    # isolines are clipped with the coarser (POLY_TOL) outlines, as before
    lakes_union = shapely.union_all([g for g, _, _ in lakes])
    iso, iso_info = build_isolines(M, region_s, lakes_union)
    ife = []
    for lab, m, g in iso:
        gw = shapely.set_precision(to_wgs_geom(g), 1e-5)
        ife.append(feat(geom_json(gw), {"hospital": lab, "minutes": m}))
    write_fc("isolines.geojson", ife)
    pinfo.update(iso_info)
    fl_grid = to_grid_geom(np.array([shape(f["geometry"]) for f in flows]))
    pinfo["flows_outside_region_km"] = round(float(shapely.length(shapely.difference(fl_grid, region_s)).sum()) / 1000, 1)

    # ---- summary
    total = int(pop.sum())
    mx = float(mins.max())
    cum = [int(pop[mins <= i].sum()) for i in range(int(math.ceil(mx)) + 1)]
    summary = {
        "total_population": total,
        "settlements": len(sfe),
        "settlements_populated": int((pop > 0).sum()),
        "max_minutes": mx,
        "slider_max": max(f["properties"]["t1"] for f in flows),
        "bands": [{"band": b, "label": BAND_LABELS[b], "min": ([0] + BAND_BREAKS)[b],
                   "max": (BAND_BREAKS + [None])[b], "residents": int(pop[bandv == b].sum()),
                   "settlements": int((bandv == b).sum())} for b in range(5)],
        "cumulative": cum,
        "units": [{"unit": u, "population": int(pop[unitv == u].sum()),
                   "share_over_30": round(float(pop[(unitv == u) & (mins > 30)].sum() / pop[unitv == u].sum()), 4),
                   "mean_minutes": round(float((pop * mins)[unitv == u].sum() / pop[unitv == u].sum()), 1)}
                  for u in ["Kozani", "Florina", "Kastoria", "Grevena"]],
        "region": {"population": total,
                   "share_over_30": round(float(pop[mins > 30].sum() / total), 4),
                   "mean_minutes": round(float((pop * mins).sum() / total), 1)},
        "generated": date.today().isoformat(),
        "sources": SOURCES,
    }
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, separators=(",", ":")),
                                      encoding="utf-8")

    # ---- report
    stats = {}
    for name in ["flows.geojson", "settlements.geojson", "hospitals.geojson", "region.geojson",
                 "units.geojson", "lakes.geojson", "isolines.geojson", "summary.json"]:
        path = OUT / name
        nfeat = len(json.loads(path.read_text())["features"]) if name.endswith("geojson") else None
        stats[name] = (path.stat().st_size, nfeat)
    nverts = sum(len(f["geometry"]["coordinates"]) for f in flows)
    ncls = defaultdict(int)
    for f in flows:
        ncls[f["properties"]["cls"]] += 1
    checks.update(pinfo)
    checks["flow_vertices"] = nverts
    checks["flow_features_by_cls"] = dict(sorted(ncls.items(), key=lambda kv: -kv[1]))
    checks["max_people_on_feature"] = max(f["properties"]["people"] for f in flows)
    write_readme(stats, checks, summary)
    print(json.dumps(checks, ensure_ascii=False, indent=1))
    tot = 0
    for k, (sz, nf) in stats.items():
        tot += sz
        print(f"{k:<22} {sz / 1e6:7.3f} MB  {nf if nf is not None else '':>6}")
    tot += (OUT / "README.md").stat().st_size
    print(f"{'total (incl. README)':<22} {tot / 1e6:7.3f} MB")


README = """# Data contract: hospital access, Western Macedonia

Generated by `scripts/07_web_export.py` on {generated}. Do not edit these files by hand;
re-run the script instead.

All GeoJSON files are `FeatureCollection`s in **WGS84 longitude/latitude** (`[lon, lat]`,
EPSG:4326), coordinates rounded to 5 decimals (about 1 m; lakes.geojson uses {lake_nd}
decimals), UTF-8, compact JSON (no whitespace). Times are **minutes of driving to the
nearest of the {n_hosp} general hospitals inside Western Macedonia** ({hosp_list}) from the
model in `scripts/02_travel_time.py` (OpenStreetMap roads, class speeds adjusted for
curvature and gradient, plus walking at 5 km/h from a settlement to its road). Only these
{n_hosp} hospitals are destinations; hospitals in neighbouring regions are not modelled.
Times are modelled estimates, not measured journey times.

| file | size | features | geometry |
|---|---:|---:|---|
{table}

Total for the folder: {total_mb:.2f} MB uncompressed (GitHub Pages serves gzip; expect
roughly a quarter of that over the wire).

## flows.geojson: the merged route tree ("roads to the hospital")

Every populated settlement's shortest route to its nearest hospital, with all routes
merged into one tree. Each feature is a `LineString` stretch of road (or a walking leg)
on which the number of residents travelling is constant.

| property | type | units | meaning |
|---|---|---|---|
| `people` | int | residents | 2021 residents whose route uses this stretch (line width) |
| `t0` | number, 1 dp | minutes | time to hospital at the **downstream** end (last coordinate) |
| `t1` | number, 1 dp | minutes | time to hospital at the **upstream** end (first coordinate); `t1 >= t0` |
| `m` | number[] , 1 dp | minutes | time to hospital at each vertex, same length and order as `coordinates`; `m[0] == t1`, `m[m.length-1] == t0`, non-increasing |
| `hospital` | string | | `label` of the hospital this route ends at (join to hospitals.geojson) |
| `cls` | string | | dominant OSM road class of the stretch by length (`motorway`, `trunk`, `primary`, `secondary`, `tertiary`, `unclassified`, `residential`, `service`, `track`, `*_link`, ...), or `access` for a walking leg |
| `code` | string | | only on `access` features: ELSTAT code of the settlement the leg starts at |

**Coordinate order is upstream to downstream**: the first coordinate is the end farther
from the hospital, the last coordinate the end nearer to it, i.e. the direction of
travel towards the hospital. Features are sorted by `t0` ascending, then `people`
descending.

**Topology.** Features are broken wherever the resident count changes (a junction where
routes merge, or a node where a settlement joins), at the hospital, and additionally so
that no feature spans much more than {max_span_target:.0f} minutes (`t1 - t0` is at most
{max_span} in this build). The last coordinate of a feature is exactly (to the rounded
coordinate) the first coordinate of the next feature downstream; the first coordinate of
a feature is either the last coordinate of one or more upstream features, or a settlement
point (for `access` legs). The downstream end of the last feature on every route is the
hospital's road node (`node` in hospitals.geojson), where `t0 == 0`.

**Access legs.** `cls == "access"` features are straight walking legs from a settlement
point (first coordinate, `t1` equals that settlement's `minutes`, to rounding) to the road
node its route starts from. Long legs are split into consecutive pieces like any other
stretch. Settlements with zero population have no flow features at all
({zero_pop} settlements); {skipped} populated settlement(s) sit exactly on their node and need no leg.

**Times along a feature.** `m[i]` is the modelled minutes still to drive from vertex `i`
to the hospital; `t1 = m[0]` at the first (upstream) coordinate and `t0 = m[last]` at the
last (downstream) coordinate, so `m` falls along the coordinate order. The time at any
point between two vertices can be interpolated linearly from their `m` values. The
largest `t1` is `summary.slider_max` ({slider_max} min). Residents within `T` minutes:
`summary.cumulative[floor(T)]` (or sum `population` over settlements with `minutes <= T`).
The page animates journeys from the village end, i.e. in coordinate order, from `t1`
down to `t0`.

**Time-space view.** `m` gives the remaining minutes at every vertex; the hospital end
of each route is the hospital's `node` coordinate in hospitals.geojson (use that, not the
building point, as the origin for bearings so that `m == 0` maps to the origin).

Line width: `people` ranges from 1 to {max_people:,}; use a square-root or log scale.
Summing `people` over features whose last coordinate is a hospital node gives that
hospital's `residents`.

## settlements.geojson

{n_sett} ELSTAT 2021 census settlements (`Point`), sorted by population descending, so
drawing in file order puts small circles on top of large ones. A few ELSTAT "settlements"
are institutions or sites rather than villages (e.g. `Ζ.Ε.Π.` near Kozani, 657 residents;
`Γενικό Νοσοκομείο Μποδοσάκειο`, the Ptolemaida hospital itself, 24; `Ξενοδοχείο
Παντελίδης`, a hotel, 14). They are kept as published.

| property | type | units | meaning |
|---|---|---|---|
| `code` | string | | ELSTAT settlement code (10 digits) |
| `name` | string | | Greek name as published by ELSTAT (often the formal/katharevousa form, e.g. `Αμύνταιον`) |
| `name_latin` | string | | ELOT 743 / ISO 843 transcription of `name` (e.g. `Amyntaion`) |
| `population` | int | residents | permanent population, 2021 census (0 for {zero_pop} settlements) |
| `minutes` | number, 1 dp | minutes | modelled driving time to the nearest hospital (incl. walking leg) |
| `hospital` | string | | `label` of the nearest hospital |
| `municipality` | string | | municipality, Greek nominative (e.g. `Άργος Ορεστικό`) |
| `municipality_latin` | string | | ELOT 743 transcription of `municipality` (e.g. `Argos Orestiko`) |
| `unit` | string | | regional unit: `Kozani`, `Grevena`, `Kastoria` or `Florina` |
| `band` | int 0..4 | | 0: <= 15 min, 1: > 15 to 30, 2: > 30 to 45, 3: > 45 to 60, 4: > 60 (from the rounded `minutes`) |

## hospitals.geojson

The {n_hosp} general hospitals of Western Macedonia (`Point`, the hospital building), the
only destinations in the model.

| property | type | units | meaning |
|---|---|---|---|
| `label` | string | | short English label; the join key used by `hospital` elsewhere |
| `name` | string | | Greek name from OpenStreetMap |
| `in_region` | bool | | inside Western Macedonia (always `true` in this build) |
| `residents` | int | residents | residents of the region whose nearest hospital this is |
| `settlements` | int | | number of settlements assigned to it, **including** zero-population ones (kept for compatibility) |
| `settlements_inhabited` | int | | number of settlements with `population > 0` assigned to it |
| `mean_minutes` | number or null | minutes | population-weighted mean `minutes` of those settlements; null if no residents |
| `node` | [lon, lat] | | the road node the hospital was snapped to; flows end here |
| `snap_m` | int | metres | distance from the building point to `node` |

## region.geojson

One feature, `Polygon` or `MultiPolygon` (currently a `Polygon`), the outline of the Region of Western Macedonia
(`name`, `name_gr`). It is the union of the four simplified regional units, so it lines
up exactly with units.geojson (area differs from the raw OSM boundary by
{symdiff} km² of {region_km2} km²).

## units.geojson

Four regional units (`MultiPolygon`/`Polygon`), simplified as one coverage so that shared
borders are identical and do not gap.

| property | type | meaning |
|---|---|---|
| `unit` | string | `Kozani`, `Grevena`, `Kastoria`, `Florina` |
| `population` | int | 2021 census residents (sum of settlements) |

## lakes.geojson

Lakes, reservoirs and wide river polygons from OpenStreetMap intersecting the region's
bounding box plus 10 km (`Polygon`/`MultiPolygon`), {n_lakes} features. Outlines are
simplified by only ~{lake_tol:.0f} m and written with {lake_nd} decimals, so that shorelines
are accurate at street zoom (e.g. Kastoria town on its isthmus). Properties: `name`
(Greek, may be null), `name_en` (may be null), `water` (`lake`, `reservoir`, `river`, ...
may be null). Lake Prespa is shared with North Macedonia and Albania; only the OSM
polygon as mapped is included.

## isolines.geojson

The 30- and 60-minute lines of the driving-time surface, drawn separately for each
hospital inside the area it serves: the 100 m cells of `travel_time_hospital.tif` whose
nearest hospital it is, assigned with the same road-node lookup and Dijkstra `source` as
`02_travel_time.py`. The surface is smoothed for display (3x3 median, Gaussian sigma
100 m, resampled to 25 m); islands and holes under 25 ha are merged away, corners are
rounded (40 m), lines simplified (~{iso_tol:.0f} m), clipped to region.geojson with lakes
removed (lake outlines simplified ~{poly_tol:.0f} m for this clip), and pieces shorter than {iso_min_km:.0f} km dropped. Lines stop where the area
served by one hospital meets another's, so each feature shows only that hospital's own
line. Approximate; settlement `minutes` are the authoritative values. One
`MultiLineString` per hospital and time; a hospital with no 60-minute line has no
60-minute feature.

| property | type | meaning |
|---|---|---|
| `hospital` | string | `label` of the hospital (join to hospitals.geojson) |
| `minutes` | int | 30 or 60 |

**Time map.** Moving every vertex to its bearing from the hospital's `node` at a distance
proportional to `minutes` turns each line into an arc of that hospital's 30- or 60-minute
ring.

## summary.json

| key | type | meaning |
|---|---|---|
| `total_population` | int | residents in all settlements |
| `settlements`, `settlements_populated` | int | counts |
| `max_minutes` | number | largest settlement `minutes` |
| `slider_max` | number | largest `t1` in flows.geojson (end of the slider) |
| `bands` | array of 5 | `band`, `label`, `min`, `max` (null = open), `residents`, `settlements` for the settlement bands |
| `cumulative` | int[] | index `i` = residents of settlements with `minutes <= i`, for i = 0 .. ceil(max_minutes); last value equals `total_population` |
| `units` | array of 4 | `unit`, `population`, `share_over_30` (fraction 0..1 of residents with minutes > 30), `mean_minutes` (population-weighted) |
| `region` | object | same three statistics for the whole region |
| `generated` | string | ISO date of the export |
| `sources` | array | `name`, `licence`, `url`, `use` for each data source; show these as attribution |

## Attribution (must be shown on the page)

- Roads, hospitals, boundaries, lakes: © OpenStreetMap contributors, ODbL.
- Population and settlement locations: Hellenic Statistical Authority (ELSTAT), 2021
  Population-Housing Census. Data processed by the author; ELSTAT bears no
  responsibility for the result.
- Terrain for road speeds: Copernicus DEM GLO-90 (© DLR e.V. 2010-2014 and © Airbus
  Defence and Space GmbH 2014-2018, provided under COPERNICUS by the EU and ESA).

## Front-end notes

- Join keys: `hospital` (flows, settlements) = `label` (hospitals).
- Settlement names: show `name` in Greek UI and `name_latin` otherwise; ELSTAT names are
  often in the formal form (`Αμύνταιον`, `Άργος Ορεστικόν`), so the Latin form keeps the
  final -n (`Amyntaion`), unlike everyday usage (`Amyntaio`).
- Draw order suggestion: lakes, units/region outline, isolines, flows (thin under
  thick: sort by `people` ascending at render time), settlements, hospitals.
- Some shortest routes run briefly outside the region's outline ({outside_km} km of
  flow lines in this build), so do not clip flows to region.geojson.
- `t0` of the last feature on each route is `0.0` at the hospital node; the 1 dp rounding
  means a few features have `t1 - t0` of up to {max_span} although the target is {max_span_target:.1f}.
- `t0`/`t1`/`m` are rounded to 0.1 min; consecutive features share the rounded value at
  the junction, so time is continuous along a route.
"""


def write_readme(stats, checks, summary):
    geo = {"flows.geojson": "LineString", "settlements.geojson": "Point", "hospitals.geojson": "Point",
           "region.geojson": "(Multi)Polygon", "units.geojson": "(Multi)Polygon",
           "lakes.geojson": "(Multi)Polygon", "isolines.geojson": "MultiLineString", "summary.json": "-"}
    rows, tot = [], 0
    for k, (sz, nf) in stats.items():
        tot += sz
        size = f"{sz / 1e6:.2f} MB" if sz >= 1e5 else f"{sz / 1e3:.1f} kB"
        rows.append(f"| `{k}` | {size} | {nf if nf is not None else '-'} | {geo[k]} |")
    sett = json.loads((OUT / "settlements.geojson").read_text())["features"]
    hosp = json.loads((OUT / "hospitals.geojson").read_text())["features"]
    text = README.format(
        generated=summary["generated"], table="\n".join(rows), total_mb=(tot + 12000) / 1e6,
        max_span_target=MAX_SPAN, max_span=checks["max_span"], slider_max=summary["slider_max"],
        zero_pop=sum(f["properties"]["population"] == 0 for f in sett),
        skipped=checks["access_skipped_zero_length"], max_people=checks["max_people_on_feature"],
        n_sett=len(sett), n_hosp=len(hosp), hosp_list=", ".join(f["properties"]["label"] for f in hosp),
        symdiff=checks["region_vs_osm_symdiff_km2"], region_km2=checks["region_km2"], iso_tol=ISO_TOL,
        iso_min_km=ISO_MIN_LEN / 1000, poly_tol=POLY_TOL, lake_tol=LAKE_TOL, lake_nd=LAKE_ND,
        n_lakes=stats["lakes.geojson"][1], outside_km=checks["flows_outside_region_km"])
    assert "()" not in text and "( " not in text, "empty blank in README"
    (OUT / "README.md").write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
