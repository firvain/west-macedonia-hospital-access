"""Extract lakes and reservoirs larger than 0.5 km2 for map context."""
import json
from pathlib import Path

import osmium
from pyproj import Transformer
from shapely.geometry import shape, mapping
from shapely.ops import transform

ROOT = Path(__file__).resolve().parents[1]
PBF = ROOT / "data/raw/osm/greece-latest.osm.pbf"
W, S, E, N = 20.2, 39.2, 23.1, 41.4
tr = Transformer.from_crs(4326, 2100, always_xy=True).transform
gj = osmium.geom.GeoJSONFactory()
out = []
flt = osmium.filter.TagFilter(("natural", "water"))
for o in osmium.FileProcessor(str(PBF)).with_areas(flt).with_filter(flt):
    if not o.is_area():
        continue
    try:
        g = shape(json.loads(gj.create_multipolygon(o)))
    except Exception:
        continue
    c = g.representative_point()
    if not (W <= c.x <= E and S <= c.y <= N):
        continue
    if transform(tr, g).area < 0.5e6:
        continue
    out.append({"type": "Feature", "geometry": mapping(g),
                "properties": {"name": o.tags.get("name"), "name:en": o.tags.get("name:en"),
                               "water": o.tags.get("water")}})
(ROOT / "data/processed/water.geojson").write_text(
    json.dumps({"type": "FeatureCollection", "features": out}, ensure_ascii=False))
print(len(out), "water bodies")
