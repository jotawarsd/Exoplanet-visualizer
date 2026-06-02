"""Cloud parameter estimation.

Produces ``CloudParams`` from a planet's equilibrium temperature, classification,
stellar metallicity, and whether an atmosphere is present.

The cloud *condensate type* is set by temperature, following the condensation
ladder reviewed in Gao et al. 2021, "Aerosols in Exoplanet Atmospheres"
(JGR: Planets):

    Teq (K)        dominant condensate        appearance
    < 150          NH3 / CH4 ice              pale blue-white, reflective
    150 - 350      water                      white, reflective
    350 - 700      hydrocarbon haze           tan/brown, absorbing (low refl)
    700 - 1300     KCl / ZnS / Na2S salts     grey-yellow, moderate
    1300 - 2000    silicate + iron            bright grey-white, HIGH refl
    > ~1500        progressive clearing       coverage falls toward 0

Outputs:
    coverage      0..1  fraction of the disc under cloud
    opacity       0..1  how strongly clouds hide what's beneath
    color_rgb     linear-sRGB cloud-top colour
    reflectivity  0..1  specular / albedo response (iron+silicate are high --
                        this is the "iron content -> shinier" requirement)

Terrestrial planets only get clouds if they retain an atmosphere (we reuse the
atmosphere estimator's presence flag). Gaseous planets are treated as almost
fully cloud-covered (the bands we see ARE cloud tops).
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass

from .colors import RGB


@dataclass(frozen=True)
class CloudParams:
    coverage: float
    opacity: float
    color_rgb: RGB
    reflectivity: float


def _seed_for(name: str) -> int:
    h = hashlib.sha1(name.encode("utf-8")).digest()
    return int.from_bytes(h[:4], "little", signed=False)


def _rng_floats(seed: int, count: int) -> list[float]:
    """Deterministic floats in [0, 1) -- xorshift32 keyed off ``seed``."""
    out = []
    s = seed or 0xDEADBEEF
    for _ in range(count):
        s ^= (s << 13) & 0xFFFFFFFF
        s ^= (s >> 17) & 0xFFFFFFFF
        s ^= (s << 5) & 0xFFFFFFFF
        s &= 0xFFFFFFFF
        out.append(s / 0x100000000)
    return out


# Temperature regime cutoffs (K).
_T_ICE = 150.0
_T_WATER = 350.0
_T_HAZE = 700.0
_T_SALT = 1300.0


# Per-regime base cloud character: color, reflectivity, base coverage, base opacity.
_CLOUD_TABLE: dict[str, dict] = {
    "ice":      {"color": (0.85, 0.90, 0.98), "refl": 0.75, "cov": 0.50, "opac": 0.60},
    "water":    {"color": (0.95, 0.96, 0.98), "refl": 0.70, "cov": 0.50, "opac": 0.70},
    "haze":     {"color": (0.75, 0.62, 0.45), "refl": 0.15, "cov": 0.85, "opac": 0.85},
    "salt":     {"color": (0.80, 0.78, 0.65), "refl": 0.45, "cov": 0.70, "opac": 0.70},
    "silicate": {"color": (0.88, 0.88, 0.92), "refl": 0.85, "cov": 0.70, "opac": 0.75},
}


def _regime(teq: float) -> str:
    if teq < _T_ICE:
        return "ice"
    if teq < _T_WATER:
        return "water"
    if teq < _T_HAZE:
        return "haze"
    if teq < _T_SALT:
        return "salt"
    return "silicate"


def _clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


def estimate(classification: str,
             pl_eqt: float | None,
             st_met: float | None,
             atmosphere_present: bool,
             name: str) -> CloudParams:
    teq = pl_eqt if (pl_eqt is not None and math.isfinite(pl_eqt)) else 288.0
    regime = _regime(teq)
    t = _CLOUD_TABLE[regime]

    color = t["color"]
    refl = t["refl"]
    coverage = t["cov"]
    opacity = t["opac"]

    # Per-planet variation so two same-temperature planets differ.
    r = _rng_floats(_seed_for(name), 2)
    coverage *= 0.7 + 0.6 * r[0]      # +/-30%

    if classification == "gaseous":
        # Gas giants: the visible surface IS cloud tops -- near-total cover.
        coverage = min(1.0, coverage * 1.3)
    else:
        # Terrestrial / unknown: no atmosphere -> no clouds at all.
        if not atmosphere_present:
            return CloudParams(0.0, 0.0, color, refl)

    # High-temperature clearing (Gao 2021): aerosol coverage falls off as the
    # atmosphere gets hot enough to keep condensates in the vapour phase.
    # Full coverage up to ~1500 K, linearly clearing to zero by ~2500 K.
    if teq > 1500.0:
        coverage *= max(0.0, 1.0 - (teq - 1500.0) / 1000.0)

    # Metallicity: more condensable material -> thicker (more opaque) clouds.
    if st_met is not None and math.isfinite(st_met):
        m = max(-0.5, min(0.5, st_met))
        opacity *= 1.0 + 0.4 * m       # 0.8x .. 1.2x

    # Clip coverage to a 0.8 ceiling so no planet is ever fully clouded --
    # always leaves some surface / band detail showing through.
    coverage = max(0.0, min(0.4, coverage))
    opacity = _clamp01(opacity)

    return CloudParams(
        coverage=round(coverage, 4),
        opacity=round(opacity, 4),
        color_rgb=color,
        reflectivity=round(refl, 4),
    )
