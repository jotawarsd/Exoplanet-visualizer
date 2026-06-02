"""Fetch the NASA Exoplanet Archive PS (Planetary Systems) table via TAP.

We use a synchronous ADQL query against the IPAC TAP service and cache the
raw result as a Parquet file under ``data/ps_raw.parquet``. The PS table has
one row per published parameter set, so the same planet may appear many
times — coalescing happens later in ``clean.py``.

Reference: https://exoplanetarchive.ipac.caltech.edu/docs/TAP/usingTAP.html
"""

from __future__ import annotations

import argparse
import io
import sys
from pathlib import Path

import pandas as pd
import requests

# Columns required by the estimator. Kept in one place so ingest, clean, and
# estimator stay aligned. Edit here when adding new columns.
COLUMNS: list[str] = [
    # identifiers
    "pl_name", "hostname",
    # planet physical params
    "pl_rade", "pl_radj",
    "pl_masse", "pl_bmasse",
    "pl_dens",
    "pl_eqt", "pl_insol",
    # orbit
    "pl_orbper", "pl_orbsmax", "pl_orbeccen",
    # host star
    "st_teff", "st_rad", "st_mass", "st_lum",
    "st_spectype", "st_met",
    # system
    "sy_dist",
    # provenance (publication year — used by clean.py to keep newer values)
    "pl_pubdate",
]

TAP_ENDPOINT = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"
DEFAULT_OUTPUT = Path(__file__).parent.parent / "data" / "ps_raw.parquet"


def build_query(columns: list[str], limit: int | None = None) -> str:
    """Build an ADQL query for the PS table."""
    cols = ", ".join(columns)
    q = f"SELECT {cols} FROM ps"
    if limit is not None:
        q = f"SELECT TOP {limit} {cols} FROM ps"
    return q


def fetch(columns: list[str] = COLUMNS, limit: int | None = None,
          timeout: int = 300) -> pd.DataFrame:
    """Run the TAP query and return a DataFrame.

    Uses ``format=csv`` because the TAP service emits well-formed CSV that
    pandas can parse directly, avoiding a VOTable XML dependency.
    """
    query = build_query(columns, limit=limit)
    params = {"query": query, "format": "csv"}
    print(f"[ingest] GET {TAP_ENDPOINT}  ({len(columns)} cols, "
          f"limit={limit})", file=sys.stderr)
    resp = requests.get(TAP_ENDPOINT, params=params, timeout=timeout)
    resp.raise_for_status()
    df = pd.read_csv(io.StringIO(resp.text))
    print(f"[ingest] fetched {len(df):,} rows", file=sys.stderr)
    return df


def save_parquet(df: pd.DataFrame, path: Path = DEFAULT_OUTPUT) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(path, index=False)
    print(f"[ingest] wrote {path}  ({path.stat().st_size / 1024:.1f} KB)",
          file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=None,
                        help="Fetch only TOP N rows (for smoke testing)")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT,
                        help="Output Parquet path")
    args = parser.parse_args(argv)

    df = fetch(limit=args.limit)
    save_parquet(df, args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
