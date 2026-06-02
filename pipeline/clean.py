"""Coalesce PS rows into one row per planet.

The PS table has one row per *published parameter set*, so a single planet
typically has 1–20+ rows. We collapse to one row per ``pl_name`` by taking,
for each column, the most recent non-null value (sorted by ``pl_pubdate``).

If every publication is null for a column, the coalesced value is null;
the estimator handles nulls explicitly downstream.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

DEFAULT_INPUT = Path(__file__).parent.parent / "data" / "ps_raw.parquet"
DEFAULT_OUTPUT = Path(__file__).parent.parent / "data" / "ps_cleaned.parquet"


def coalesce(df: pd.DataFrame) -> pd.DataFrame:
    """Collapse PS rows to one row per planet.

    Sorts each planet's rows by ``pl_pubdate`` descending (most recent first),
    then for every column takes the first non-null value.
    """
    if df.empty:
        return df

    # pl_pubdate is "YYYY-MM" — string-sortable. NaT/None pushed to the end
    # of each group by sorting descending with na_position='last'.
    df = df.sort_values("pl_pubdate", ascending=False, na_position="last")

    # For each group, walk columns and take the first non-null entry.
    # ``first()`` on a groupby with ``skipna=True`` does exactly this.
    grouped = df.groupby("pl_name", sort=False, as_index=False)
    cleaned = grouped.first()

    # Recompute density when missing but mass and radius are present.
    # 1 Earth mass = 5.9722e27 g; 1 Earth radius = 6.3781e8 cm.
    # rho [g/cm³] = M_kg / ((4/3) * pi * R_m^3) -- but we use Earth units:
    # rho = 5.513 * M_earth / R_earth^3 (since Earth itself has rho = 5.513).
    needs_density = cleaned["pl_dens"].isna() & cleaned["pl_masse"].notna() \
        & cleaned["pl_rade"].notna() & (cleaned["pl_rade"] > 0)
    cleaned.loc[needs_density, "pl_dens"] = (
        5.513 * cleaned.loc[needs_density, "pl_masse"]
        / cleaned.loc[needs_density, "pl_rade"] ** 3
    )

    return cleaned


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)

    print(f"[clean] reading {args.input}", file=sys.stderr)
    raw = pd.read_parquet(args.input)
    print(f"[clean] {len(raw):,} raw rows, "
          f"{raw['pl_name'].nunique():,} unique planets", file=sys.stderr)

    cleaned = coalesce(raw)
    print(f"[clean] {len(cleaned):,} cleaned rows", file=sys.stderr)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    cleaned.to_parquet(args.output, index=False)
    print(f"[clean] wrote {args.output}  "
          f"({args.output.stat().st_size / 1024:.1f} KB)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
