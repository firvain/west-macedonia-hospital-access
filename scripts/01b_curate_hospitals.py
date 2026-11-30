"""Select general public hospitals with emergency departments from the OSM extract.

OSM's amenity=hospital also contains health centres, private clinics and specialist
units; those are excluded here. The list is hand-curated by OSM id.
"""
import json
from pathlib import Path

P = Path(__file__).resolve().parents[1] / "data/processed"
# Project decision: only hospitals inside Western Macedonia count as destinations.
IN_REGION_ONLY = True

KEEP = {
    # inside Western Macedonia
    "node/1759913837": ("Grevena", True),
    "way/197927701": ("Kozani", True),
    "way/731931540": ("Ptolemaida", True),
    "way/160973695": ("Kastoria", True),
    "way/1016744477": ("Florina", True),
    # neighbouring regions (may be nearer for border villages)
    "way/463896474": ("Veria", False),
    "way/679843380": ("Naousa", False),
    "way/245520872": ("Edessa", False),
    "way/1068063201": ("Giannitsa", False),
    "way/381523212": ("Katerini", False),
    "way/125691497": ("Ioannina (University)", False),
    "way/249835377": ("Ioannina (Chatzikosta)", False),
    "way/158692980": ("Trikala", False),
    "way/31658943": ("Larissa (University)", False),
    "way/76618304": ("Larissa (General)", False),
}
feats = json.loads((P / "hospitals.geojson").read_text())["features"]
out = []
for f in feats:
    k = f["properties"]["osm"]
    if k in KEEP:
        f["properties"]["label"], f["properties"]["in_region"] = KEEP[k]
        if f["properties"]["in_region"] or not IN_REGION_ONLY:
            out.append(f)
assert len(out) == sum(1 for v in KEEP.values() if v[1] or not IN_REGION_ONLY)
(P / "hospitals_curated.geojson").write_text(
    json.dumps({"type": "FeatureCollection", "features": out}, ensure_ascii=False))
print(len(out), "hospitals kept")
