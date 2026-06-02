"""Gas-giant parameter estimation.

Outputs ``GasParams``:
    band_color_a_rgb, band_color_b_rgb   -- two-tone band palette
    band_count                            -- visual count (6..14)
    turbulence                            -- 0..1, strength of warping/noise

Heuristics:
    - Color palette is interpolated over Teq:
        cold  -> Neptune cyan
        warm  -> Jupiter cream/tan
        hot   -> dim red (cloud-top silicates)
    - Band count is driven by rotation-rate proxy = 1 / orbital period.
      Tidally-locked hot planets (orb < ~10 d) -> few bands.
      Cold long-period planets -> many bands (Jupiter-like).
    - Turbulence rises with temperature (hotter -> more storm activity).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .colors import RGB, mix_palette


@dataclass(frozen=True)
class GasParams:
    band_color_a_rgb: RGB
    band_color_b_rgb: RGB
    band_count: int
    turbulence: float


# Two-tone palettes -- "a" is the darker band, "b" is the lighter band.
_BAND_A: list[tuple[float, RGB]] = [
    (0.0,    (0.30, 0.45, 0.65)),    # deep Neptune blue
    (200.0,  (0.30, 0.50, 0.70)),
    (500.0,  (0.55, 0.40, 0.25)),    # Jupiter dark band
    (900.0,  (0.50, 0.25, 0.18)),
    (1500.0, (0.35, 0.10, 0.08)),
    (3000.0, (0.20, 0.05, 0.04)),
]
_BAND_B: list[tuple[float, RGB]] = [
    (0.0,    (0.60, 0.78, 0.92)),    # pale cyan
    (200.0,  (0.65, 0.80, 0.92)),
    (500.0,  (0.92, 0.85, 0.65)),    # Jupiter cream
    (900.0,  (0.90, 0.65, 0.40)),
    (1500.0, (0.70, 0.30, 0.20)),
    (3000.0, (0.45, 0.12, 0.10)),
]


def estimate(pl_eqt: float | None,
             pl_orbper: float | None) -> GasParams:
    teq = pl_eqt if (pl_eqt is not None and math.isfinite(pl_eqt)) else 200.0
    color_a = mix_palette(_BAND_A, teq)
    color_b = mix_palette(_BAND_B, teq)

    # Band count: 6 (tidally locked) .. 14 (cold long-period).
    if pl_orbper is None or not math.isfinite(pl_orbper):
        band_count = 8
    elif pl_orbper < 10.0:
        band_count = 6                  # likely tidally locked hot giant
    elif pl_orbper < 100.0:
        band_count = 8
    elif pl_orbper < 1000.0:
        band_count = 10
    else:
        band_count = 12

    # Turbulence: log-rises with temperature (Earth ~ 0.2, hot Jupiter ~ 0.9).
    turb = max(0.05, min(0.95, 0.15 + (teq - 100.0) / 1800.0))

    return GasParams(
        band_color_a_rgb=color_a,
        band_color_b_rgb=color_b,
        band_count=band_count,
        turbulence=round(turb, 4),
    )
