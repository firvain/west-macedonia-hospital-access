"""Render the hospital travel-time map of Western Macedonia to output/."""
import json
from pathlib import Path

import numpy as np
import rasterio
from rasterio.features import geometry_mask
from rasterio.merge import merge
from rasterio.warp import reproject, Resampling
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patheffects as pe
from matplotlib.collections import LineCollection
from matplotlib.colors import LightSource, to_rgb
from matplotlib.patches import Rectangle
from pyproj import Transformer
from shapely import transform as shp_transform
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "data/processed"
OUT = ROOT / "output"
OUT.mkdir(exist_ok=True)

plt.rcParams["font.family"] = ["Avenir Next", "Helvetica Neue", "DejaVu Sans"]
INK, INK2, SURFACE, OUTSIDE = "#1f1f1f", "#5c5c5c", "#ffffff", "#ecebe7"
BREAKS = [0, 15, 30, 45, 60, 90, np.inf]
LABELS = ["under 15", "15–30", "30–45", "45–60", "60–90", "over 90"]
RAMP = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#1b64be", "#0e3d7e"]  # one hue, light -> dark
WATER = "#f7f7f5"

EN = {"Κοζάνη": "Kozani", "Πτολεμαΐδα": "Ptolemaida", "Φλώρινα": "Florina", "Καστοριά": "Kastoria",
      "Γρεβενά": "Grevena", "Σιάτιστα": "Siatista", "Σέρβια": "Servia", "Αμύνταιο": "Amyntaio",
      "Άργος Ορεστικό": "Argos Orestiko", "Δεσκάτη": "Deskati", "Βελβεντός": "Velventos",
      "Νεάπολη": "Neapoli", "Τσοτύλι": "Tsotyli", "Σαμαρίνα": "Samarina", "Ψαράδες": "Psarades",
      "Γράμος": "Gramos", "Πεντάλοφος": "Pentalofos", "Βροντερό": "Vrontero", "Νεστόριο": "Nestorio",
      "Νυμφαίο": "Nymfaio", "Χρυσή": "Chrysi", "Κυψέλη": "Kypseli"}
TOWNS = ["Σιάτιστα", "Σέρβια", "Αμύνταιο", "Άργος Ορεστικό", "Νεάπολη", "Τσοτύλι", "Βελβεντός"]
CALLOUTS = ["Σαμαρίνα", "Ψαράδες", "Γράμος", "Πεντάλοφος", "Δεσκάτη", "Νεστόριο", "Νυμφαίο", "Χρυσή"]
# label offsets in points (dx, dy, ha)
OFFSET = {"Kozani": (9, -3, "left"), "Veria": (-9, -3, "right"), "Ptolemaida": (9, -3, "left"), "Florina": (9, -3, "left"),
          "Kastoria": (9, 4, "left"), "Grevena": (9, -3, "left"), "Argos Orestiko": (6, -9, "left"),
          "Psarades": (-6, 6, "right"), "Gramos": (-2, 8, "center"), "Samarina": (0, -13, "center"),
          "Pentalofos": (6, 4, "left"), "Deskati": (6, -3, "left"), "Nestorio": (6, -10, "left"),
          "Chrysi": (-2, 8, "center"), "Velventos": (6, -3, "left"), "Tsotyli": (6, 3, "left")}

to_grid = Transformer.from_crs(4326, 2100, always_xy=True)


def proj(geom):
    return shp_transform(geom, lambda c: np.column_stack(to_grid.transform(c[:, 0], c[:, 1])))


def halo(w=2.2, c="white", a=0.9):
    return [pe.withStroke(linewidth=w, foreground=c, alpha=a)]


def main():
    with rasterio.open(P / "travel_time_hospital.tif") as src:
        t = src.read(1)
        tr, crs, shp = src.transform, src.crs, src.shape
        b = src.bounds
    extent = (b.left, b.right, b.bottom, b.top)

    admin = json.loads((P / "admin.geojson").read_text())["features"]
    region = proj(next(shape(f["geometry"]) for f in admin
                       if f["properties"].get("admin_level") == "5"
                       and "Δυτικής Μακεδονίας" in f["properties"].get("name", "")))
    units = [proj(shape(f["geometry"])) for f in admin
             if f["properties"].get("admin_level") == "6"
             and any(k in f["properties"].get("name", "") for k in ("Κοζάνης", "Καστοριάς", "Φλώρινας", "Γρεβενών"))]
    water = [proj(shape(f["geometry"])) for f in json.loads((P / "water.geojson").read_text())["features"]]
    inside = geometry_mask([region], shp, tr, invert=True)
    wmask = geometry_mask(water, shp, tr, invert=True)

    # hillshade on the same grid
    srcs = [rasterio.open(f) for f in sorted((ROOT / "data/raw/dem").glob("*.tif"))]
    dem, dtr = merge(srcs)
    z = np.zeros(shp, "float32")
    reproject(dem[0], z, src_transform=dtr, src_crs="EPSG:4326", dst_transform=tr, dst_crs=crs,
              resampling=Resampling.bilinear)
    hs = LightSource(azdeg=315, altdeg=45).hillshade(z, vert_exag=2.0, dx=100, dy=100)
    shade_in = (0.72 + 0.36 * hs)[..., None]
    shade_out = (0.86 + 0.18 * hs)[..., None]

    cls = np.digitize(t, BREAKS[1:-1])
    rgb = np.array([to_rgb(c) for c in RAMP])[cls]
    img = np.where(inside[..., None], np.clip(rgb * shade_in, 0, 1),
                   np.clip(np.array(to_rgb(OUTSIDE)) * shade_out, 0, 1))
    img[wmask] = to_rgb(WATER)

    fig = plt.figure(figsize=(11, 12.6), dpi=200, facecolor=SURFACE)
    ax = fig.add_axes([0.03, 0.075, 0.94, 0.80])
    ax.imshow(img, extent=extent, interpolation="bilinear", zorder=1)
    minx, miny, maxx, maxy = region.bounds
    pad = 5000
    ax.set_xlim(minx - pad, maxx + pad); ax.set_ylim(miny - pad, maxy + pad)
    ax.set_aspect("equal"); ax.axis("off")

    # water outlines
    for g in water:
        for poly in getattr(g, "geoms", [g]):
            ax.plot(*poly.exterior.xy, color="#9a9a96", lw=0.4, zorder=2)

    # main roads
    d = np.load(P / "roads.npz")
    x, y = to_grid.transform(d["lon"], d["lat"])
    ends = np.cumsum(d["way_len"]); starts = ends - d["way_len"]
    for classes, lw in ((("primary",), 0.45), (("trunk",), 0.75), (("motorway",), 1.1)):
        segs = [np.column_stack([x[s:e], y[s:e]]) for s, e, c in zip(starts, ends, d["way_class"])
                if c in classes]
        ax.add_collection(LineCollection(segs, colors="white", linewidths=lw + 0.9, alpha=0.55, zorder=3))
        ax.add_collection(LineCollection(segs, colors="#2b2b2b", linewidths=lw, alpha=0.8, zorder=4))

    # boundaries
    for g in units:
        for poly in getattr(g, "geoms", [g]):
            ax.plot(*poly.exterior.xy, color="white", lw=0.9, alpha=0.9, zorder=5)
    for poly in getattr(region, "geoms", [region]):
        ax.plot(*poly.exterior.xy, color=INK, lw=1.1, zorder=6)

    # settlements
    places = json.loads((P / "places_times.geojson").read_text())["features"]
    by_name = {}
    for f in places:
        by_name.setdefault(f["properties"]["name"], f)

    def label(name, text, size, weight="regular", color=INK):
        f = by_name[name]
        px, py = to_grid.transform(*f["geometry"]["coordinates"])
        dx, dy, ha = OFFSET.get(EN[name], (6, -3, "left"))
        ax.annotate(text, (px, py), xytext=(dx, dy), textcoords="offset points", ha=ha, fontsize=size,
                    fontweight=weight, color=color, path_effects=halo(), zorder=9)
        return px, py

    for n in TOWNS:
        px, py = label(n, EN[n], 8.5)
        ax.plot(px, py, "o", ms=3.2, mfc="white", mec=INK, mew=0.7, zorder=8)
    for n in CALLOUTS:
        m = by_name[n]["properties"]["minutes"]
        px, py = label(n, f"{EN[n]}  {m:.0f} min", 8.5, "regular")
        ax.plot(px, py, "o", ms=3.6, mfc=INK, mec="white", mew=0.8, zorder=8)

    # hospitals
    for f in json.loads((P / "hospitals_curated.geojson").read_text())["features"]:
        hx, hy = to_grid.transform(*f["geometry"]["coordinates"])
        if not (minx - pad < hx < maxx + pad and miny - pad < hy < maxy + pad):
            continue
        inr = f["properties"]["in_region"]
        ax.plot(hx, hy, "s", ms=9.5, mfc="white", mec=INK, mew=1.0, zorder=10)
        ax.text(hx, hy, "H", ha="center", va="center_baseline", fontsize=7, fontweight="bold",
                color=INK, zorder=11)
        lab = f["properties"]["label"]
        dx, dy, ha = OFFSET.get(lab, (9, -3, "left"))
        ax.annotate(lab, (hx, hy), xytext=(dx, dy), textcoords="offset points", ha=ha,
                    fontsize=11 if inr else 8.5, fontweight="bold" if inr else "regular",
                    color=INK if inr else INK2, path_effects=halo(2.6), zorder=11)

    # scale bar (20 km)
    sx, sy = minx + 2000, miny - 1500
    ax.plot([sx, sx + 20000], [sy, sy], color=INK, lw=1.4, zorder=12, solid_capstyle="butt")
    ax.text(sx + 10000, sy + 1400, "20 km", ha="center", fontsize=8, color=INK, path_effects=halo(), zorder=12)

    # title block
    mins = np.array([f["properties"]["minutes"] for f in places])
    n = len(mins)
    fig.text(0.04, 0.955, "How far is the hospital?", fontsize=26, fontweight="bold", color=INK)
    fig.text(0.04, 0.927, "Driving time to the nearest general hospital, Western Macedonia, Greece",
             fontsize=13, color=INK2)
    fig.text(0.04, 0.899,
             f"Of {n} mapped settlements, {np.mean(mins > 30):.0%} are more than 30 minutes away "
             f"and {np.sum(mins > 60)} are more than an hour away.",
             fontsize=10.5, color=INK2)

    # legend
    lax = fig.add_axes([0.62, 0.928, 0.34, 0.05]); lax.axis("off")
    lax.set_xlim(0, 6); lax.set_ylim(0, 1)
    lax.text(0, 0.86, "Minutes by car", fontsize=9, color=INK2, va="bottom")
    for i, (c, lab) in enumerate(zip(RAMP, LABELS)):
        lax.add_patch(Rectangle((i + 0.02, 0.42), 0.96, 0.36, fc=c, ec="none"))
        lax.text(i + 0.5, 0.30, lab, ha="center", va="top", fontsize=8, color=INK)

    fig.text(0.04, 0.045,
             "H  general hospital with emergency department.   Dark dots: selected remote villages. "
             "White lines: regional unit borders.   Grey lines: motorways and main roads.",
             fontsize=8.2, color=INK2)
    fig.text(0.04, 0.012,
             "Model: free-flow speeds by road class, reduced for bends and gradient; unpaved roads capped at 25 km/h; "
             "land away from any road is reached on foot at 5 km/h.\nNo traffic, weather or winter closures. "
             "Data: © OpenStreetMap contributors (ODbL), Copernicus DEM GLO-90. Estimates, not measured journey times.",
             fontsize=7.6, color=INK2, linespacing=1.5)

    fig.savefig(OUT / "hospital_travel_time_western_macedonia.png", facecolor=SURFACE)
    share = [(lab, float(np.mean((cls == i)[inside & ~wmask]))) for i, lab in enumerate(LABELS)]
    print("area share by class:", [(l, f"{s:.0%}") for l, s in share])
    print("settlements >30:", f"{np.mean(mins > 30):.0%}", ">60:", int(np.sum(mins > 60)))


if __name__ == "__main__":
    main()
