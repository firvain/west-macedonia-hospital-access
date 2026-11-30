"""Cross-check modelled driving times against an independent router (OSRM).

For every settlement in data/processed/places_times.geojson, asks the OSRM table
service for the driving duration and distance to each of the curated hospitals
(direction settlement -> hospital), takes the minimum per settlement and compares
it with the modelled `minutes`.

Engine: public OSRM demo server (router.project-osrm.org); if that is unavailable or
refuses, the FOSSGIS instance (routing.openstreetmap.de/routed-car). Usage rules
followed: batches of 50 sources x 15 destinations, at most one request per second,
sequential requests only, a generic User-Agent, polite retry with backoff. Only
coordinates are sent.

Output: data/processed/validation/osrm_check.csv
Optional: --raw-dir DIR saves each raw JSON response (for further analysis).
"""
import argparse
import csv
import json
import math
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "data/processed"
OUT = P / "validation/osrm_check.csv"

ENGINES = [
    ("osrm-demo", "https://router.project-osrm.org/table/v1/driving/"),
    ("fossgis", "https://routing.openstreetmap.de/routed-car/table/v1/driving/"),
]
USER_AGENT = "osrm-table-client/1.0 (python-urllib)"
BATCH = 50
MIN_INTERVAL = 1.1      # seconds between request starts (policy: <= 1 req/s)
MAX_TRIES = 5

_last = [0.0]


def _throttle():
    wait = MIN_INTERVAL - (time.monotonic() - _last[0])
    if wait > 0:
        time.sleep(wait)
    _last[0] = time.monotonic()


def fetch(base, coords, n_src, n_dst):
    path = ";".join(f"{lon:.6f},{lat:.6f}" for lon, lat in coords)
    q = ("sources=" + ";".join(str(i) for i in range(n_src))
         + "&destinations=" + ";".join(str(n_src + j) for j in range(n_dst))
         + "&annotations=duration,distance")
    url = f"{base}{path}?{q}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    delay = 2.0
    last_err = None
    for attempt in range(1, MAX_TRIES + 1):
        _throttle()
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                js = json.loads(r.read().decode("utf-8"))
            if js.get("code") != "Ok":
                raise RuntimeError(f"OSRM code {js.get('code')}: {js.get('message')}")
            return js
        except urllib.error.HTTPError as e:
            body = e.read()[:300].decode("utf-8", "replace")
            last_err = f"HTTP {e.code}: {body}"
            if e.code not in (429, 500, 502, 503, 504):
                break                       # client error: do not hammer
            retry_after = e.headers.get("Retry-After")
            if retry_after and retry_after.isdigit():
                delay = max(delay, float(retry_after))
        except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError) as e:
            last_err = f"{type(e).__name__}: {e}"
        print(f"    attempt {attempt} failed ({last_err}); waiting {delay:.0f} s")
        time.sleep(delay)
        delay *= 2
    raise RuntimeError(last_err)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw-dir", type=Path, default=None)
    args = ap.parse_args()
    if args.raw_dir:
        args.raw_dir.mkdir(parents=True, exist_ok=True)

    places = json.loads((P / "places_times.geojson").read_text())["features"]
    hosp = json.loads((P / "hospitals_curated.geojson").read_text())["features"]
    hcoords = [tuple(f["geometry"]["coordinates"][:2]) for f in hosp]
    hlabels = [f["properties"]["label"] for f in hosp]

    engine_i = 0
    rows, failures = [], []
    batches = [places[i:i + BATCH] for i in range(0, len(places), BATCH)]
    for b, batch in enumerate(batches):
        coords = [tuple(f["geometry"]["coordinates"][:2]) for f in batch] + hcoords
        js = None
        while engine_i < len(ENGINES):
            name, base = ENGINES[engine_i]
            try:
                print(f"batch {b + 1}/{len(batches)} ({len(batch)} sources) via {name}")
                js = fetch(base, coords, len(batch), len(hcoords))
                break
            except RuntimeError as e:
                print(f"  {name} failed: {e}")
                if b == 0:              # engine unusable from the start: fall back
                    engine_i += 1
                    continue
                break                   # mid-run failure: record, keep one engine
        if engine_i >= len(ENGINES):
            raise SystemExit("No permitted OSRM instance answered; stopping.")
        if args.raw_dir and js is not None:
            (args.raw_dir / f"batch_{b:02d}.json").write_text(json.dumps(
                {"engine": ENGINES[engine_i][0], "names": [f["properties"].get("name") for f in batch],
                 "hospitals": hlabels, "response": js}, ensure_ascii=False))
        for k, f in enumerate(batch):
            pr = f["properties"]
            lon, lat = f["geometry"]["coordinates"][:2]
            row = dict(name=pr.get("name"), place=pr.get("place"), lon=round(lon, 6),
                       lat=round(lat, 6), model_min=pr.get("minutes"),
                       model_hospital=pr.get("hospital"), osrm_min=None, osrm_hospital=None,
                       osrm_km=None, osrm_snap_m=None, diff_min=None, ratio=None)
            if js is None:
                failures.append(pr.get("name"))
                rows.append(row)
                continue
            dur = js["durations"][k]
            dist = js["distances"][k]
            row["osrm_snap_m"] = round(js["sources"][k]["distance"], 1)
            cand = [(d, j) for j, d in enumerate(dur) if d is not None]
            if not cand:
                failures.append(pr.get("name"))
                rows.append(row)
                continue
            d, j = min(cand)
            om = d / 60.0
            row.update(osrm_min=round(om, 2), osrm_hospital=hlabels[j],
                       osrm_km=round(dist[j] / 1000.0, 3) if dist[j] is not None else None)
            mm = pr.get("minutes")
            if mm is not None:
                row["diff_min"] = round(mm - om, 2)
                row["ratio"] = round(mm / om, 4) if om > 0 else math.nan
            rows.append(row)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    ok = sum(r["osrm_min"] is not None for r in rows)
    print(f"engine {ENGINES[engine_i][0]}; {ok}/{len(rows)} settlements with a result; "
          f"failures: {failures or 'none'}")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
