#!/usr/bin/env python3
"""Rebuilds the bundled reference data for airlines, route airports and aircraft facts.

  airlines.json         ICAO airline code -> [name, IATA code]
  route_airports.json   airport code used in route files -> [short code, town, lat, lon]
  aircraft_facts.json   type code -> [engines, engine kind, wingspan ft, length ft, seats, top speed kt]

Sources (all free to reuse):
  * Virtual Radar Server standing data, CC0: https://github.com/vradarserver/standing-data
  * FAA Aircraft Characteristics Database, US government work:
    https://www.faa.gov/airports/engineering/aircraft_char_database (the .xlsx)
  * tools/type_extras.csv: typical seats and top speeds, typed in by hand (approximate)

Usage: build_data.py <standing-data folder> <FAA .xlsx>     (needs openpyxl)
"""
import csv, glob, json, os, sys

import openpyxl

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src, faa = sys.argv[1], sys.argv[2]


def rows(pattern):
    """Every CSV row (as a dict) in the standing-data files matching a pattern."""
    for path in sorted(glob.glob(os.path.join(src, pattern))):
        with open(path, encoding="utf-8-sig", newline="") as f:
            yield from csv.DictReader(f)


def save(name, data):
    with open(os.path.join(ROOT, name), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(name, len(data), os.path.getsize(os.path.join(ROOT, name)))


# Airlines that have an ICAO code, since callsigns start with it.
save("airlines.json", {r["ICAO"]: [r["Name"], r["IATA"]] for r in rows("airlines/schema-01/airlines.csv") if len(r["ICAO"]) == 3})

# Only airports that at least one route uses, to keep the file small.
used = set()
for r in rows("routes/schema-01/*/*.csv"):
    used.update(r["AirportCodes"].split("-"))
airports = {}
for r in rows("airports/schema-01/*/*.csv"):
    if r["Code"] in used:
        airports[r["Code"]] = [r["IATA"] or r["ICAO"] or r["Code"], r["Location"] or r["Name"],
                               round(float(r["Latitude"]), 2), round(float(r["Longitude"]), 2)]
save("route_airports.json", airports)

# Facts for the types the app can name (aircraft_types.json).
with open(os.path.join(ROOT, "aircraft_types.json"), encoding="utf-8") as f:
    types = json.load(f)
# Standing data knows the engine count and kind (Jet, Turboprop/turbine, Piston, Electric) of nearly every type.
engines = {}
for r in rows("model-type/schema-01/*.csv"):
    if r["Engines"].isdigit():
        engines.setdefault(r["ICAO"], (int(r["Engines"]), r["EngineTypeCode"]))
# The FAA has the dimensions. Prefer the wingspan with winglets when it lists one.
size = {}
sheet = openpyxl.load_workbook(faa, read_only=True, data_only=True)["ACD_Data"].iter_rows(values_only=True)
head = list(next(sheet))
num = lambda v: v if isinstance(v, (int, float)) and v > 0 else None
for r in sheet:
    r = dict(zip(head, r))
    if r["ICAO_Code"]:
        size.setdefault(r["ICAO_Code"], (
            num(r["Wingspan_ft_with_winglets_sharklets"]) or num(r["Wingspan_ft_without_winglets_sharklets"]), num(r["Length_ft"])))
extras = {}
with open(os.path.join(ROOT, "tools", "type_extras.csv"), encoding="utf-8", newline="") as f:
    for r in csv.DictReader(f):
        for t in r["types"].split():
            extras[t] = (int(r["seats"]) if r["seats"] else None, int(r["top_kt"]) if r["top_kt"] else None)
# Long-range A321neos are the same size as the plain one, but the sources only list A21N.
for t in ("A21NX", "A21NY"):
    engines[t], size[t] = engines["A21N"], size["A21N"]
facts = {}
for t in types:
    n, kind = engines.get(t, (None, None))
    span, length = size.get(t, (None, None))
    seats, top = extras.get(t, (None, None))
    row = [n, kind, round(span) if span else None, round(length) if length else None, seats, top]
    if any(v is not None for v in row):
        facts[t] = row
missing = [t for t in extras if t not in types]
if missing:
    print("extras for unknown types:", missing)
save("aircraft_facts.json", facts)
