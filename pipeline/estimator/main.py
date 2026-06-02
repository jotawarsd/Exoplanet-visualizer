"""Estimator orchestrator.

Reads ``data/ps_cleaned.parquet`` and writes ``data/planets.json`` in the
schema defined in ``docs/parameter-schema.md`` (and ``PLAN.md``).

For every row:
    1. classify terrestrial / gaseous / unknown
    2. compute star color
    3. estimate atmosphere
    4. estimate surface (terrestrial) OR gas bands (gaseous)
    5. assemble JSON entry with provenance

Usage:
    python -m pipeline.estimator.main
    python -m pipeline.estimator.main --input <parquet> --output <json>
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import random
import sys
from pathlib import Path

import pandas as pd

from . import atmosphere, classify, clouds, colors, gas, surface

DEFAULT_INPUT = Path(__file__).parent.parent.parent / "data" / "ps_cleaned.parquet"
DEFAULT_OUTPUT = Path(__file__).parent.parent.parent / "data" / "planets.json"


def _none_if_nan(x):
    if x is None:
        return None
    try:
        if isinstance(x, float) and math.isnan(x):
            return None
    except (TypeError, ValueError):
        pass
    return x


def _round_rgb(rgb, digits: int = 4):
    return [round(float(c), digits) for c in rgb]


def _seed_for(name: str) -> int:
    h = hashlib.sha1(name.encode("utf-8")).digest()
    return int.from_bytes(h[:4], "little", signed=False)


# Columns the estimator consumes -- nulls in any of these are tracked in
# provenance so the renderer can warn the user.
_TRACKED_NULLS = [
    "pl_rade", "pl_masse", "pl_dens", "pl_eqt",
    "st_teff", "st_spectype", "st_met",
]


def _star_color(teff, spectype):
    teff = _none_if_nan(teff)
    spectype = _none_if_nan(spectype)
    if teff is not None and math.isfinite(teff) and teff > 0:
        return colors.teff_to_rgb(teff)
    rgb = colors.spectype_to_rgb(spectype)
    if rgb is not None:
        return rgb
    # Default to Sun-like.
    return colors.teff_to_rgb(5778.0)


def build_entry(row: pd.Series, fetched_at: str) -> dict:
    name = str(row["pl_name"])
    hostname = str(row["hostname"])

    pl_dens = _none_if_nan(row.get("pl_dens"))
    pl_rade = _none_if_nan(row.get("pl_rade"))
    pl_masse = _none_if_nan(row.get("pl_masse"))
    pl_eqt = _none_if_nan(row.get("pl_eqt"))
    pl_orbper = _none_if_nan(row.get("pl_orbper"))
    pl_orbsmax = _none_if_nan(row.get("pl_orbsmax"))   # orbital semi-major axis (AU) = star<->planet distance
    st_teff = _none_if_nan(row.get("st_teff"))
    st_spectype = _none_if_nan(row.get("st_spectype"))
    st_met = _none_if_nan(row.get("st_met"))
    st_rad = _none_if_nan(row.get("st_rad"))
    st_mass = _none_if_nan(row.get("st_mass"))
    st_lum = _none_if_nan(row.get("st_lum"))
    sy_dist = _none_if_nan(row.get("sy_dist"))   # system distance from Earth (parsecs)

    # 1. classification
    cls = classify.classify(pl_dens, pl_rade)

    # 2. star color
    star_rgb = _star_color(st_teff, st_spectype)
    # st_lum is log10(L/Lsun). Convert to linear ratio for the shader.
    if st_lum is not None and math.isfinite(st_lum):
        luminosity_rel = float(10.0 ** st_lum)
    else:
        luminosity_rel = 1.0

    # 3. atmosphere
    atm = atmosphere.estimate(cls.classification, cls.gaseous_blend,
                               pl_eqt, pl_masse, pl_rade)

    # 3b. clouds (needs the atmosphere-presence flag for terrestrial worlds)
    cl = clouds.estimate(cls.classification, pl_eqt, st_met,
                         atm.present, name)

    # 4. surface or gas
    surface_dict = None
    gas_dict = None
    if cls.classification in ("terrestrial", "unknown"):
        s = surface.estimate(name, pl_eqt, st_met, pl_dens)
        surface_dict = {
            "land_fraction": s.land_fraction,
            "ice_fraction": s.ice_fraction,
            "land_color_rgb": _round_rgb(s.land_color_rgb),
            "land_variation": s.land_variation,
            "water_color_rgb": _round_rgb(s.water_color_rgb),
            "ice_color_rgb": _round_rgb(s.ice_color_rgb),
            "noise_scale": s.noise_scale,
            "noise_octaves": s.noise_octaves,
            "density_used": s.density_used,
        }
    if cls.classification in ("gaseous", "unknown"):
        g = gas.estimate(pl_eqt, pl_orbper)
        gas_dict = {
            "band_color_a_rgb": _round_rgb(g.band_color_a_rgb),
            "band_color_b_rgb": _round_rgb(g.band_color_b_rgb),
            "band_count": g.band_count,
            "turbulence": g.turbulence,
        }

    # provenance: list of input columns that were null for this planet
    nulls = [c for c in _TRACKED_NULLS
             if _none_if_nan(row.get(c)) is None]

    entry = {
        "name": name,
        "hostname": hostname,
        "classification": cls.classification,
        "gaseous_blend": round(cls.gaseous_blend, 4),
        "confidence": round(cls.confidence, 4),
        "radius_earth": _none_if_nan(pl_rade),
        "distance_pc": sy_dist,            # distance from Earth in parsecs (null if unknown)
        "orbit_smax_au": pl_orbsmax,       # star<->planet distance in AU (null if unknown)
        "seed": _seed_for(name),
        "star": {
            "teff_K": _none_if_nan(st_teff),
            "color_linear_rgb": _round_rgb(star_rgb),
            "radius_solar": _none_if_nan(st_rad),
            "mass_solar": _none_if_nan(st_mass),
            "luminosity_relative": round(luminosity_rel, 6),
            "spectype": st_spectype,
        },
        "atmosphere": {
            "present": atm.present,
            "color_linear_rgb": _round_rgb(atm.color_linear_rgb),
            "thickness_rel": round(atm.thickness_rel, 4),
            "density": round(atm.density, 4),
        },
        "clouds": {
            "coverage": cl.coverage,
            "opacity": cl.opacity,
            "color_rgb": _round_rgb(cl.color_rgb),
            "reflectivity": cl.reflectivity,
        },
        "surface": surface_dict,
        "gas": gas_dict,
        "provenance": {
            "source": "NASA Exoplanet Archive PS",
            "fetched_at": fetched_at,
            "nulls": nulls,
        },
    }
    return entry


def _density_used(entry: dict) -> bool:
    s = entry.get("surface")
    return bool(s and s.get("density_used"))


def build_all(df: pd.DataFrame, fetched_at: str | None = None) -> dict:
    if fetched_at is None:
        fetched_at = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    planets = [build_entry(row, fetched_at) for _, row in df.iterrows()]

    # Pull the first 10 entries that used pl_dens for surface estimation
    # to the top so they're easy to spot-check. Shuffle the rest into
    # random positions (deterministic via fixed seed).
    top = [p for p in planets if _density_used(p)][:10]
    top_ids = {id(p) for p in top}
    rest = [p for p in planets if id(p) not in top_ids]
    random.Random(0).shuffle(rest)
    ordered = top + rest
    return {"version": 1, "planets": ordered}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)

    print(f"[estimator] reading {args.input}", file=sys.stderr)
    df = pd.read_parquet(args.input)
    print(f"[estimator] {len(df):,} planets", file=sys.stderr)

    # before = len(df)
    # df = df.dropna(subset=_TRACKED_NULLS).reset_index(drop=True)
    # print(f"[estimator] {before - len(df):,} dropped for null required params; "
    #       f"{len(df):,} remain", file=sys.stderr)

    result = build_all(df)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)
    print(f"[estimator] wrote {args.output}  "
          f"({args.output.stat().st_size / 1024:.1f} KB)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
