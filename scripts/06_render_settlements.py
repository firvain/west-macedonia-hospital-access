"""Settlement view: circles sized by 2021 population (ELSTAT), coloured by driving
time to the nearest general hospital. Writes output/hospital_access_settlements_*.png"""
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
from pyproj import Transformer
from shapely import transform as shp_transform
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "data/processed"
OUT = ROOT / "output"

plt.rcParams["font.family"] = ["Avenir Next", "Helvetica Neue", "DejaVu Sans"]
INK, INK2, SURFACE = "#1f1f1f", "#5c5c5c", "#ffffff"
LAND, OUTSIDE, WATER = "#fbfbf8", "#e6e5e1", "#dde3e8"
BREAKS = [15, 30, 45, 60]
LABELS = ["under 15 min", "15–30", "30–45", "45–60", "over 60"]
RAMP = ["#84b9f3", "#519ced", "#257de0", "#1757ac", "#0b2f63"]   # one hue, light -> dark
K_SIZE, MIN_SIZE = 0.036, 7.0                                       # marker area (pt^2) per resident

HOSPITAL_TOWNS = {"Kozani": (0, -36, "center"), "Ptolemaida": (24, 6, "left"), "Florina": (14, 8, "left"),
                  "Kastoria": (14, 8, "left"), "Grevena": (12, -12, "left")}
# ELSTAT name -> (label, dx, dy, ha)
CALLOUTS = {"Δεσκάτη": ("Deskati", 9, -3, "left"), "Σαμαρίνα": ("Samarina", 0, -19, "center"),
            "Πεντάλοφος": ("Pentalofos", 7, -3, "left"), "Γράμος": ("Gramos", 0, 7, "center"),
            "Ψαράδες": ("Psarades", -7, -4, "right"), "Λιβαδερόν": ("Livadero", 8, -3, "left"),
            "Επταχώρι": ("Eptachori", -7, -3, "right"), "Σιάτιστα": ("Siatista", 9, -3, "left"),
            "Αμύνταιον": ("Amyntaio", 9, -3, "left"), "Σέρβια": ("Servia", 9, -3, "left"),
            "Άργος Ορεστικόν": ("Argos Orestiko", 10, -10, "left"), "Νεστόριον": ("Nestorio", 6, 5, "left"),
            "Βελβεντός": ("Velventos", 8, -3, "left")}
WITH_FIGURES = {"Δεσκάτη", "Σαμαρίνα", "Πεντάλοφος", "Γράμος", "Ψαράδες", "Λιβαδερόν", "Επταχώρι"}

to_grid = Transformer.from_crs(4326, 2100, always_xy=True)


def proj(geom):
    return shp_transform(geom, lambda c: np.column_stack(to_grid.transform(c[:, 0], c[:, 1])))


def halo(w=2.4):
    return [pe.withStroke(linewidth=w, foreground="white", alpha=0.92)]


def main():
    with rasterio.open(P / "travel_time_hospital.tif") as src:
        tr, crs, shp, b = src.transform, src.crs, src.shape, src.bounds
    extent = (b.left, b.right, b.bottom, b.top)
    admin = json.loads((P / "admin.geojson").read_text())["features"]
    region = proj(next(shape(f["geometry"]) for f in admin
                       if f["properties"].get("admin_level") == "5"
                       and "Δυτικής Μακεδονίας" in f["properties"].get("name", "")))
    units = [proj(shape(f["geometry"])) for f in admin if f["properties"].get("admin_level") == "6"
             and any(k in f["properties"].get("name", "") for k in ("Κοζάνης", "Καστοριάς", "Φλώρινας", "Γρεβενών"))]
    water = [proj(shape(f["geometry"])) for f in json.loads((P / "water.geojson").read_text())["features"]]
    inside = geometry_mask([region], shp, tr, invert=True)
    wmask = geometry_mask(water, shp, tr, invert=True)

    srcs = [rasterio.open(f) for f in sorted((ROOT / "data/raw/dem").glob("*.tif"))]
    dem, dtr = merge(srcs)
    z = np.zeros(shp, "float32")
    reproject(dem[0], z, src_transform=dtr, src_crs="EPSG:4326", dst_transform=tr, dst_crs=crs,
              resampling=Resampling.bilinear)
    hs = LightSource(azdeg=315, altdeg=45).hillshade(z, vert_exag=2.0, dx=100, dy=100)
    shade = (0.84 + 0.20 * hs)[..., None]
    img = np.clip(np.where(inside[..., None], to_rgb(LAND), to_rgb(OUTSIDE)) * shade, 0, 1)
    img[wmask] = to_rgb(WATER)

    fig = plt.figure(figsize=(11, 12.6), dpi=200, facecolor=SURFACE)
    ax = fig.add_axes([0.03, 0.07, 0.94, 0.785])
    ax.imshow(img, extent=extent, interpolation="bilinear", zorder=1)
    minx, miny, maxx, maxy = region.bounds
    pad = 5000
    ax.set_xlim(minx - pad, maxx + pad); ax.set_ylim(miny - pad, maxy + pad)
    ax.set_aspect("equal"); ax.axis("off")

    d = np.load(P / "roads.npz")
    x, y = to_grid.transform(d["lon"], d["lat"])
    ends = np.cumsum(d["way_len"]); starts = ends - d["way_len"]
    for classes, lw in ((("primary", "secondary"), 0.4), (("trunk",), 0.6), (("motorway",), 0.9)):
        segs = [np.column_stack([x[s:e], y[s:e]]) for s, e, c in zip(starts, ends, d["way_class"])
                if c in classes]
        ax.add_collection(LineCollection(segs, colors="#8d8d89", linewidths=lw, alpha=0.75, zorder=3))
    for g in units:
        for poly in getattr(g, "geoms", [g]):
            ax.plot(*poly.exterior.xy, color="#6f6f6b", lw=0.7, ls=(0, (4, 3)), zorder=4)
    for poly in getattr(region, "geoms", [region]):
        ax.plot(*poly.exterior.xy, color=INK, lw=1.1, zorder=5)

    # --- settlements ---
    S = json.loads((P / "settlements_times.geojson").read_text())["features"]
    sx, sy = to_grid.transform([f["geometry"]["coordinates"][0] for f in S],
                               [f["geometry"]["coordinates"][1] for f in S])
    sx, sy = np.array(sx), np.array(sy)
    pop = np.array([f["properties"]["population"] for f in S])
    mins = np.array([f["properties"]["minutes"] for f in S])
    cls = np.digitize(mins, BREAKS)
    size = np.maximum(pop * K_SIZE, MIN_SIZE)
    order = np.argsort(-pop)                       # big first, small on top
    live = order[pop[order] > 0]
    empty = order[pop[order] == 0]
    ax.scatter(sx[live], sy[live], s=size[live], c=[RAMP[c] for c in cls[live]],
               edgecolors="white", linewidths=0.6, zorder=6)
    ax.scatter(sx[live], sy[live], s=size[live] + 3, facecolors="none", edgecolors="#3c4a5c",
               linewidths=0.3, alpha=0.7, zorder=6.5)
    ax.scatter(sx[empty], sy[empty], s=9, facecolors="none", edgecolors=INK2, linewidths=0.6, zorder=6)

    def find(name):
        m = [i for i, f in enumerate(S) if f["properties"]["name"] == name]
        if len(m) > 1:                             # same name in several places: take the largest
            m = [max(m, key=lambda i: pop[i])]
        assert m, name
        return m[0]

    for name, (lab, dx, dy, ha) in CALLOUTS.items():
        i = find(name)
        txt = f"{lab}\n{pop[i]:,} people · {mins[i]:.0f} min" if name in WITH_FIGURES else lab
        ax.annotate(txt, (sx[i], sy[i]), xytext=(dx, dy), textcoords="offset points", ha=ha,
                    va="center" if "\n" not in txt else ("top" if dy < 0 else "bottom"),
                    fontsize=8.3, color=INK, linespacing=0.85, path_effects=halo(), zorder=9)

    for f in json.loads((P / "hospitals_curated.geojson").read_text())["features"]:
        hx, hy = to_grid.transform(*f["geometry"]["coordinates"])
        if not (minx - pad < hx < maxx + pad and miny - pad < hy < maxy + pad):
            continue
        lab, inr = f["properties"]["label"], f["properties"]["in_region"]
        ax.plot(hx, hy, "s", ms=8, mfc="white", mec=INK, mew=0.9, zorder=10)
        ax.text(hx, hy, "H", ha="center", va="center_baseline", fontsize=6, fontweight="bold",
                color=INK, zorder=11)
        dx, dy, ha = HOSPITAL_TOWNS.get(lab, (8, -3, "right" if lab == "Veria" else "left"))
        if lab == "Veria":
            dx = -8
        ax.annotate(lab, (hx, hy), xytext=(dx, dy), textcoords="offset points", ha=ha,
                    fontsize=11 if inr else 8.5, fontweight="bold" if inr else "regular",
                    color=INK if inr else INK2, path_effects=halo(2.8), zorder=11)

    # scale bar and size legend
    bx, by = minx + 2000, miny - 1500
    ax.plot([bx, bx + 20000], [by, by], color=INK, lw=1.4, zorder=12, solid_capstyle="butt")
    ax.text(bx + 10000, by + 1400, "20 km", ha="center", fontsize=8, color=INK, path_effects=halo(), zorder=12)
    lx, cy = minx + 5000, maxy - 500
    ax.text(minx + 1200, maxy + 3300, "Residents (2021)", fontsize=8.5, color=INK2,
            path_effects=halo(), zorder=12)
    for p_, off in ((40000, 0), (10000, 9500), (1000, 15500), (100, 19500)):
        ax.scatter([lx + off], [cy], s=max(p_ * K_SIZE, MIN_SIZE), facecolors="#c9d3de",
                   edgecolors="#3c4a5c", linewidths=0.5, zorder=12)
        ax.text(lx + off, cy - 5600, f"{p_:,}", ha="center", fontsize=7.8, color=INK,
                path_effects=halo(), zorder=12)
    ax.scatter([lx + 23500], [cy], s=9, facecolors="none", edgecolors=INK2, linewidths=0.6, zorder=12)
    ax.text(lx + 23500, cy - 5600, "none", ha="center", fontsize=7.8, color=INK, path_effects=halo(), zorder=12)

    # --- header ---
    tot = pop.sum()
    far30, far60 = pop[mins > 30].sum(), pop[mins > 60].sum()
    fig.text(0.04, 0.955, "Who lives far from a hospital?", fontsize=26, fontweight="bold", color=INK)
    fig.text(0.04, 0.927, "Settlements of Western Macedonia by population and driving time",
             fontsize=13, color=INK2)
    fig.text(0.04, 0.908, "to the nearest general hospital", fontsize=13, color=INK2)
    fig.text(0.04, 0.884,
             f"{pop[mins <= 30].sum() / tot:.0%} of the region's {tot:,} residents are within 30 minutes. "
             f"{round(far30, -2):,} people are further away,", fontsize=10.5, color=INK)
    fig.text(0.04, 0.868, f"and {round(far60, -2):,} of them live more than an hour from a hospital.",
             fontsize=10.5, color=INK)

    # residents by time band (doubles as the colour legend)
    bax = fig.add_axes([0.735, 0.895, 0.15, 0.075])
    people = np.array([pop[cls == i].sum() for i in range(5)])
    yy = np.arange(5)[::-1]
    bax.barh(yy, people, height=0.72, color=RAMP)
    bax.set_xlim(0, people.max()); bax.set_ylim(-0.6, 4.6); bax.axis("off")
    for yv, lab, n in zip(yy, LABELS, people):
        bax.text(-people.max() * 0.04, yv, lab, ha="right", va="center", fontsize=8.3, color=INK)
        bax.text(n + people.max() * 0.03, yv, f"{n:,}", ha="left", va="center", fontsize=8.3, color=INK)
    fig.text(0.645, 0.977, "Residents by driving time to hospital", fontsize=9, color=INK2)

    fig.text(0.04, 0.045,
             "Each circle is one settlement; area is proportional to residents. Open circles had no permanent "
             "residents in 2021.   H  general hospital with emergency department.",
             fontsize=8.2, color=INK2)
    fig.text(0.04, 0.012,
             "Population and settlement locations: Hellenic Statistical Authority (ELSTAT), 2021 Population-Housing Census; "
             "processed by the author, ELSTAT bears no responsibility for the result.\n"
             "Roads: © OpenStreetMap contributors (ODbL). Terrain: Copernicus DEM GLO-90. "
             "Driving times are model estimates without traffic, weather or winter closures.",
             fontsize=7.6, color=INK2, linespacing=1.5)

    fig.savefig(OUT / "hospital_access_settlements_western_macedonia.png", facecolor=SURFACE)
    print("people by band:", dict(zip(LABELS, people.tolist())))


if __name__ == "__main__":
    main()
