# Roads to the nearest hospital: Western Macedonia

Interactive map of driving time to the nearest general hospital in the Region of Western Macedonia, Greece.

**Live map:** https://firvain.github.io/west-macedonia-hospital-access/

Every resident's fastest route to their nearest hospital is drawn and merged into one network. Line width shows how many residents use each stretch of road; colour shows how far they still have to drive. A time slider grows the network outward from the hospitals, and a "Travel time" view redraws the map so that distance on screen equals driving time.

Headline figures (2021 census population, model estimates):

- 91% of the region's 254,595 residents live within 30 minutes of a hospital.
- About 23,900 residents are further than 30 minutes, and about 1,700 are more than an hour away.
- Grevena is the worst-served regional unit: 29% of its residents are beyond 30 minutes.

## How the times are calculated

1. Drivable roads are taken from OpenStreetMap, including tracks.
2. Each road segment gets a speed from its road class or posted limit, reduced for bends and gradient (measured over 400 m stretches, using the Copernicus elevation model). Unpaved roads are capped at 25 km/h.
3. A shortest-path search from the five general hospitals inside the region (Kozani, Ptolemaida, Grevena, Kastoria, Florina) gives every road point its time to the nearest hospital.
4. The last stretch from a settlement to the road is walked at 5 km/h.

The bend and gradient reductions are empirical rules, not calibrated physical laws.

## Limits

- Model estimates, not measured journey times.
- No traffic, weather or winter road closures, and no delays at junctions.
- Only the five hospitals inside Western Macedonia are counted. Hospitals in neighbouring Greek regions, and across the border in Albania and North Macedonia, are not, even where they are closer. This affects 12 settlements and 720 residents on the eastern and southern edges, mostly by about one minute.
- Health centres and other primary care are not included; "hospital" means a general hospital with an emergency department.

## Validation

| Compared with | Result |
|---|---|
| Eurostat/GISCO official travel-time grid (TomTom speeds) | Model about 4-5% slower; median difference 1.3 minutes; 90% of cells within 10 minutes |
| OSRM open routing engine, 546 places | Model about 15% faster at the median; correlation 0.97 |

Comparison tables are in `data/processed/validation/`.

## Repository layout

| Path | Contents |
|---|---|
| `docs/` | The published site (static HTML, CSS, JavaScript; MapLibre GL JS vendored) |
| `docs/data/` | Web data and its data contract (`README.md`) |
| `scripts/` | The pipeline, run in numbered order |
| `data/processed/` | Small intermediate and result files |
| `output/` | Static map images |

Large inputs (`data/raw/`, the road network cache and rasters) are not in the repository; the scripts and the README files beside each download record where they came from.

## Reproducing

Requires Python 3.12 with `numpy scipy geopandas shapely pyproj rasterio matplotlib osmium openpyxl`.

1. Download the Greece extract from Geofabrik to `data/raw/osm/`, the Copernicus GLO-90 tiles for N39-N41, E020-E023 to `data/raw/dem/`, and the ELSTAT 2021 settlement population table and settlement locations to `data/raw/elstat/`.
2. Run `01_extract_osm.py`, `01b_curate_hospitals.py`, `01c_extract_water.py`, `01d_elstat_settlements.py`, `02_travel_time.py`, then `07_web_export.py`.
3. `03_render_map.py` and `06_render_settlements.py` produce the static images; `04_` and `05_` are the validation comparisons.

## Sources and attribution

- **Roads, hospitals, boundaries, lakes:** © OpenStreetMap contributors, Open Database License (ODbL).
- **Population and settlement locations:** Hellenic Statistical Authority (ELSTAT), 2021 Population-Housing Census. The data have been processed; ELSTAT bears no responsibility for the result.
- **Terrain:** Copernicus DEM GLO-90, © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA.
- **Validation benchmark:** Eurostat/GISCO geographic accessibility grid; OSRM demo server.
- **Map library:** MapLibre GL JS (BSD-3-Clause), vendored in `docs/vendor/`.
