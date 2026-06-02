"""Atmosphere parameter estimation.

Outputs (dataclass ``AtmosphereParams``):
    present              -- bool
    color_linear_rgb     -- linear sRGB tint of the limb haze
    thickness_rel        -- shell thickness as a fraction of planet radius
    density              -- visual density multiplier (0..2-ish)

Presence rule:
    - Gaseous planets always have an atmosphere.
    - Terrestrial planets have one if (a) escape velocity is high enough to
      retain gas at their equilibrium temperature, and (b) Teq < ~1500 K
      (above that the surface vaporises and any atmosphere is thin/short-
      lived in our visual model).

Color is interpolated over Teq through a hand-chosen palette per class.
Thickness scales with the escape-velocity proxy.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .classify import Classification
from .colors import RGB, mix_palette


# Earth reference for the escape-velocity proxy. v_esc ∝ sqrt(M/R), so we
# compute the *ratio* to Earth's escape velocity directly from the formula:
#     v_esc_rel = sqrt(M_earth_units / R_earth_units)
# This avoids carrying constants and keeps "Earth = 1.0".

def _escape_velocity_rel(pl_masse: float | None,
                        pl_rade: float | None) -> float | None:
    if (pl_masse is None or pl_rade is None
            or not math.isfinite(pl_masse) or not math.isfinite(pl_rade)
            or pl_rade <= 0):
        return None
    return math.sqrt(pl_masse / pl_rade)


@dataclass(frozen=True)
class AtmosphereParams:
    present: bool
    color_linear_rgb: RGB
    thickness_rel: float
    density: float


# ----- palettes -----------------------------------------------------------
# Linear-sRGB triples. Hand-tuned to read well against the planet body.

_GAS_PALETTE: list[tuple[float, RGB]] = [
    (0.0,    (0.55, 0.80, 0.95)),   # 0 K   -- pale cyan (methane, cold)
    (200.0,  (0.50, 0.75, 0.92)),   # Neptune-ish
    (500.0,  (0.92, 0.85, 0.65)),   # Jupiter cream
    (900.0,  (0.85, 0.55, 0.35)),   # warm tan
    (1500.0, (0.55, 0.20, 0.15)),   # hot Jupiter dim red
    (3000.0, (0.30, 0.08, 0.07)),
]

_TERRESTRIAL_PALETTE: list[tuple[float, RGB]] = [
    (0.0,   (0.75, 0.85, 0.95)),    # icy haze
    (220.0, (0.70, 0.82, 0.95)),    # cold blue
    (288.0, (0.55, 0.72, 0.95)),    # Earth-like blue
    (400.0, (0.85, 0.75, 0.55)),    # warm haze
    (700.0, (0.90, 0.50, 0.30)),    # Venus-orange
    (1500.0, (0.55, 0.20, 0.10)),   # lava haze
]


def estimate(classification: Classification,
             gaseous_blend: float,
             pl_eqt: float | None,
             pl_masse: float | None,
             pl_rade: float | None) -> AtmosphereParams:
    """Estimate atmosphere parameters."""
    teq = pl_eqt if (pl_eqt is not None and math.isfinite(pl_eqt)) else 255.0
    v_esc_rel = _escape_velocity_rel(pl_masse, pl_rade)

    # ---- presence ----
    if classification == "gaseous":
        present = True
    elif classification == "terrestrial":
        # Earth has v_esc_rel = 1.0. Below ~0.4 (Moon-like) gas escapes
        # quickly. Above ~1500 K the surface is too hot to keep an atmo
        # in our visual model.
        if v_esc_rel is None:
            present = teq < 1500.0  # assume Earth-ish if unknown
        else:
            present = v_esc_rel >= 0.4 and teq < 1500.0
    else:  # unknown
        present = teq < 1500.0

    # ---- color (palette blended by Teq, then mixed by gaseous_blend) ----
    terr_color = mix_palette(_TERRESTRIAL_PALETTE, teq)
    gas_color = mix_palette(_GAS_PALETTE, teq)
    t = max(0.0, min(1.0, gaseous_blend))
    color = (
        terr_color[0] + (gas_color[0] - terr_color[0]) * t,
        terr_color[1] + (gas_color[1] - terr_color[1]) * t,
        terr_color[2] + (gas_color[2] - terr_color[2]) * t,
    )

    # ---- thickness & density ----
    # Gaseous: thicker shell (puffier planets look the part).
    # Terrestrial: thin shell scaled by escape velocity (heavier -> thicker).
    if classification == "gaseous":
        thickness_rel = 0.12
        density = 1.2
    else:
        if v_esc_rel is None:
            thickness_rel = 0.05
            density = 1.0
        else:
            thickness_rel = 0.02 + 0.06 * min(1.5, v_esc_rel)
            density = 0.4 + 0.8 * min(1.5, v_esc_rel)

    if not present:
        # Keep color so a UI override can switch it back on, but zero out
        # the visible thickness.
        thickness_rel = 0.0
        density = 0.0

    return AtmosphereParams(present, color, thickness_rel, density)
