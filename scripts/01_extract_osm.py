"""Extract roads, hospitals, places and admin boundaries from the Greece OSM extract.

Outputs (data/processed):
  roads.npz         flattened way geometry + tags needed for routing
  hospitals.geojson amenity=hospital features (points; polygons as centroids)
  places.geojson    place=city/town/village/hamlet nodes
  admin.geojson     Western Macedonia region (level 5) and its regional units (level 6)
"""
import json
import sys
from pathlib import Path

import numpy as np
import osmium
from shapely.geometry import shape, mapping

ROOT = Path(__file__).resolve().parents[1]
PBF = ROOT / "data/raw/osm/greece-latest.osm.pbf"
OUT = ROOT / "data/processed"

# Region plus a generous buffer so routes and hospitals outside it are available.
W, S, E, N = 20.2, 39.2, 23.1, 41.4

DRIVABLE = {
    "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
    "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified",
    "residential", "living_street", "service", "track", "road",
}
NO_ACCESS = {"no", "private"}
UNPAVED = {"unpaved", "gravel", "dirt", "ground", "compacted", "fine_gravel", "earth",
           "sand", "mud", "grass", "pebblestone", "rock"}


def in_bbox(lon, lat):
    return W <= lon <= E and S <= lat <= N


def extract_roads():
    node_ids, lons, lats = [], [], []
    way_len, way_class, way_oneway, way_maxspeed, way_struct, way_id = [], [], [], [], [], []
    way_unpaved = []
    fp = (osmium.FileProcessor(str(PBF), osmium.osm.NODE | osmium.osm.WAY)
          .with_locations()
          .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
          .with_filter(osmium.filter.KeyFilter("highway")))
    for w in fp:
        hw = w.tags.get("highway")
        if hw not in DRIVABLE:
            continue
        if w.tags.get("access") in NO_ACCESS or w.tags.get("motor_vehicle") in NO_ACCESS:
            continue
        if w.tags.get("area") == "yes":
            continue
        pts = [(n.ref, n.lon, n.lat) for n in w.nodes if n.location.valid()]
        if len(pts) < 2 or not any(in_bbox(p[1], p[2]) for p in pts):
            continue
        ow = w.tags.get("oneway", "")
        if ow in ("yes", "1", "true"):
            oneway = 1
        elif ow in ("-1", "reverse"):
            oneway = -1
        elif ow == "no":
            oneway = 0
        elif hw in ("motorway", "motorway_link") or w.tags.get("junction") == "roundabout":
            oneway = 1
        else:
            oneway = 0
        try:
            ms = float(w.tags.get("maxspeed", "").split()[0])
        except (ValueError, IndexError):
            ms = np.nan
        struct = 1 if (w.tags.get("tunnel") in ("yes", "building_passage")
                       or w.tags.get("bridge") not in (None, "no")) else 0
        unpaved = 1 if w.tags.get("surface") in UNPAVED else 0
        way_unpaved.append(unpaved)
        for r, lo, la in pts:
            node_ids.append(r); lons.append(lo); lats.append(la)
        way_len.append(len(pts)); way_class.append(hw); way_oneway.append(oneway)
        way_maxspeed.append(ms); way_struct.append(struct); way_id.append(w.id)
    np.savez_compressed(
        OUT / "roads.npz",
        node_ids=np.array(node_ids, dtype=np.int64),
        lon=np.array(lons), lat=np.array(lats),
        way_len=np.array(way_len, dtype=np.int32),
        way_class=np.array(way_class), way_oneway=np.array(way_oneway, dtype=np.int8),
        way_maxspeed=np.array(way_maxspeed, dtype=np.float32),
        way_struct=np.array(way_struct, dtype=np.int8),
        way_unpaved=np.array(way_unpaved, dtype=np.int8),
        way_id=np.array(way_id, dtype=np.int64),
    )
    print(f"roads: {len(way_len)} ways, {len(node_ids)} way-nodes", flush=True)


def tags_dict(o, keys):
    return {k: o.tags.get(k) for k in keys if o.tags.get(k) is not None}


def extract_features():
    gj = osmium.geom.GeoJSONFactory()
    hosp, places, admin = [], [], []
    hkeys = ["name", "name:en", "operator", "operator:type", "emergency", "healthcare",
             "healthcare:speciality", "beds"]
    area_filter = osmium.filter.TagFilter(("amenity", "hospital"), ("boundary", "administrative"))
    fp = (osmium.FileProcessor(str(PBF))
          .with_areas(area_filter)
          .with_filter(osmium.filter.KeyFilter("amenity", "place", "boundary")))
    for o in fp:
        if o.is_node():
            lon, lat = o.lon, o.lat
            if not in_bbox(lon, lat):
                continue
            if o.tags.get("amenity") == "hospital":
                hosp.append({"type": "Feature",
                             "geometry": {"type": "Point", "coordinates": [lon, lat]},
                             "properties": {"osm": f"node/{o.id}", **tags_dict(o, hkeys)}})
            pl = o.tags.get("place")
            if pl in ("city", "town", "village", "hamlet"):
                places.append({"type": "Feature",
                               "geometry": {"type": "Point", "coordinates": [lon, lat]},
                               "properties": {"osm": f"node/{o.id}", "place": pl,
                                              **tags_dict(o, ["name", "name:en", "population", "ele"])}})
        elif o.is_area():
            is_h = o.tags.get("amenity") == "hospital"
            is_a = (o.tags.get("boundary") == "administrative"
                    and o.tags.get("admin_level") in ("5", "6", "7"))
            if not (is_h or is_a):
                continue
            try:
                geom = shape(json.loads(gj.create_multipolygon(o)))
            except Exception as e:  # invalid geometry
                print("skip area", o.orig_id(), e, file=sys.stderr)
                continue
            src = f"{'way' if o.from_way() else 'relation'}/{o.orig_id()}"
            if is_h:
                c = geom.representative_point()
                if in_bbox(c.x, c.y):
                    hosp.append({"type": "Feature",
                                 "geometry": {"type": "Point", "coordinates": [c.x, c.y]},
                                 "properties": {"osm": src, **tags_dict(o, hkeys)}})
            if is_a:
                c = geom.representative_point()
                if in_bbox(c.x, c.y):
                    admin.append({"type": "Feature", "geometry": mapping(geom),
                                  "properties": {"osm": src, **tags_dict(
                                      o, ["name", "name:en", "admin_level", "ref"])}})
    for name, feats in (("hospitals", hosp), ("places", places), ("admin", admin)):
        (OUT / f"{name}.geojson").write_text(
            json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False))
        print(f"{name}: {len(feats)}", flush=True)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    extract_features()
    extract_roads()
