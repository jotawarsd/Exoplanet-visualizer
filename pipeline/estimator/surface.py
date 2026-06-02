"""Terrestrial surface parameter estimation.

The output ``SurfaceParams`` carries everything the planet-surface shader
needs:
    land_fraction          % of the surface that is solid (vs. liquid/ice)
    ice_fraction           polar/global ice coverage (added on top)
    land_color_rgb         dominant rock/soil color
    land_variation         0..1 strength of secondary noise hue modulation
    water_color_rgb        liquid color (used even for lava worlds)
    ice_color_rgb          ice / cloud-deck color
    noise_scale            spatial frequency of base continents
    noise_octaves          fractal octave count

Temperature regimes drive the palette:
    cold     ( Teq < 250  K )  -- icy / snowball
    temperate( 250..330 K )    -- Earth-like
    warm     ( 330..400 K )    -- dry desert
    hot      ( 400..1000 K )   -- Venus / desert+rock
    lava     ( > 1000 K )      -- molten

The land/sea split uses a *seeded RNG keyed by planet name* so the same
planet always produces the same surface, while different planets vary.
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass

from .colors import RGB


@dataclass(frozen=True)
class SurfaceParams:
    land_fraction: float
    ice_fraction: float
    land_color_rgb: RGB
    land_variation: float
    water_color_rgb: RGB
    ice_color_rgb: RGB
    noise_scale: float
    noise_octaves: int
    density_used: bool = False


def _seed_for(name: str) -> int:
    """Stable 32-bit seed from planet name (hash is process-stable)."""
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


# Temperature regime cutoffs (K)
_T_COLD = 250.0
_T_TEMPERATE = 330.0
_T_WARM = 400.0
_T_HOT = 1000.0


def _regime(teq: float) -> str:
    if teq < _T_COLD:
        return "cold"
    if teq < _T_TEMPERATE:
        return "temperate"
    if teq < _T_WARM:
        return "warm"
    if teq < _T_HOT:
        return "hot"
    return "lava"


# Per-regime base palettes (linear sRGB).
_LAND_BASE: dict[str, RGB] = {
    "cold":      (0.60, 0.62, 0.68),    # grey rock under ice
    "temperate": (0.42, 0.32, 0.22),    # brown soil
    "warm":      (0.72, 0.55, 0.32),    # tan desert
    "hot":       (0.55, 0.30, 0.18),    # rust/red rock
    "lava":      (0.18, 0.10, 0.08),    # dark basalt
}
_WATER_BASE: dict[str, RGB] = {
    "cold":      (0.20, 0.35, 0.55),    # under-ice ocean
    "temperate": (0.08, 0.28, 0.55),    # Earth ocean
    "warm":      (0.10, 0.30, 0.50),
    "hot":       (0.25, 0.18, 0.30),    # exotic (acid? rare)
    "lava":      (1.00, 0.45, 0.10),    # molten "water" = lava
}
_ICE_BASE: dict[str, RGB] = {
    "cold":      (0.94, 0.96, 0.99),
    "temperate": (0.92, 0.95, 0.98),
    "warm":      (0.95, 0.93, 0.88),    # rare; sun-bleached salt flats
    "hot":       (0.80, 0.70, 0.55),    # ash/dust
    "lava":      (0.40, 0.20, 0.12),    # crusted basalt
}


def _land_sea_fraction(regime: str, name: str) -> tuple[float, float]:
    """Return (land_fraction, ice_fraction) for the regime, seeded by name."""
    r = _rng_floats(_seed_for(name), 3)

    if regime == "cold":
        # Mostly ice; small bare-rock land patches.
        land = 0.05 + 0.20 * r[0]      # 5..25%
        ice = 0.65 + 0.30 * r[1]       # 65..95%
    elif regime == "temperate":
        # Centred on Earth (29% land), spread 25..60%.
        land = 0.25 + 0.35 * r[0]
        ice = 0.04 + 0.08 * r[1]       # small polar caps
    elif regime == "warm":
        # Dry; mostly land, a little sea.
        land = 0.65 + 0.25 * r[0]
        ice = 0.0
    elif regime == "hot":
        # No liquid water; treat as ~all land.
        land = 0.92 + 0.06 * r[0]
        ice = 0.0
    else:  # lava
        # "Water" is lava lakes -- variable coverage.
        land = 0.55 + 0.30 * r[0]
        ice = 0.0

    return land, ice


# Anchors for density-based color shift (linear sRGB).
# Higher density => more iron => darker, neutral-grey shift.
# Lower density  => more silicate/volatiles => paler, warmer shift.
_DENSE_ANCHOR: RGB = (0.22, 0.20, 0.18)   # iron-rich, Mercury-like
_LIGHT_ANCHOR: RGB = (0.78, 0.72, 0.62)   # pale silicate / dust
_EARTH_DENS = 5.51                         # g/cm^3, reference


def _density_shift(base: RGB, pl_dens: float | None) -> tuple[RGB, bool]:
    """Blend ``base`` toward an iron-dark or silicate-pale anchor based on
    bulk density. Returns (shifted_color, whether_density_was_applied)."""
    if pl_dens is None or not math.isfinite(pl_dens) or pl_dens <= 0:
        return base, False
    if pl_dens >= _EARTH_DENS:
        # Cap at ~8 g/cm^3 (denser than pure rock; iron-dominated worlds).
        t = min(1.0, (pl_dens - _EARTH_DENS) / (8.0 - _EARTH_DENS))
        w = 0.50 * t   # up to 50% blend toward iron
        anchor = _DENSE_ANCHOR
    else:
        # Floor at ~2.0 g/cm^3 (below this is gaseous territory anyway).
        t = min(1.0, (_EARTH_DENS - pl_dens) / (_EARTH_DENS - 2.0))
        w = 0.40 * t   # up to 40% blend toward silicate
        anchor = _LIGHT_ANCHOR
    out = tuple(base[i] * (1.0 - w) + anchor[i] * w for i in range(3))
    return out, True  # type: ignore[return-value]


def _land_variation(st_met: float | None) -> float:
    """Higher metallicity -> more mineral variety -> higher variation."""
    if st_met is None or not math.isfinite(st_met):
        return 0.30
    # st_met is [Fe/H], typically -0.5..+0.5. Map to [0.15, 0.55].
    v = 0.30 + 0.40 * max(-0.5, min(0.5, st_met))
    return max(0.10, min(0.70, v))


def estimate(name: str,
             pl_eqt: float | None,
             st_met: float | None,
             pl_dens: float | None = None) -> SurfaceParams:
    teq = pl_eqt if (pl_eqt is not None and math.isfinite(pl_eqt)) else 288.0
    regime = _regime(teq)

    land, ice = _land_sea_fraction(regime, name)

    base_land = _LAND_BASE[regime]
    land_color, density_used = _density_shift(base_land, pl_dens)

    return SurfaceParams(
        land_fraction=round(land, 4),
        ice_fraction=round(ice, 4),
        land_color_rgb=land_color,
        land_variation=round(_land_variation(st_met), 4),
        water_color_rgb=_WATER_BASE[regime],
        ice_color_rgb=_ICE_BASE[regime],
        noise_scale=2.0,
        noise_octaves=7,
        density_used=density_used,
    )
