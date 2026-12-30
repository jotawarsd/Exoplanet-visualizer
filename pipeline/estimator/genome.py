"""Terrain genome: 40 procedural-terrain parameters per solid planet.

Hand-written archetypes (airless rock, desert, temperate, ocean, ice, lava)
are blended with weights that are smooth in temperature, atmosphere, density
and size, plus a seeded roll; each parameter then gets seeded jitter and is
clamped to the range listed in ``_TABLE``. No machine learning. The order in
``PARAM_NAMES`` is the upload order (ten vec4s, four per line) and the JSON
``genome.params`` order.

Values that physics decides are not left to the blend:

    flow_direction  seeded angle in radians (angles cannot be averaged)
    volcanism       heat and tidal flexing (short period + eccentricity)
    liquid_type     0 none, 1 water, 2 lava, 3 cold hydrocarbon
    liquid_level    covered fraction of the surface, from ``surface``
    ice_coverage    from ``surface``

Liquid / ice rule, so this agrees with ``surface`` (which the current renderer
draws as: land where height is above a ``land_fraction`` threshold, ice painted
over the top by latitude):

    * water, hydrocarbon: liquid_level starts at 1 - land_fraction.  Water is
      then nudged up by the ocean weight and down by the desert + rock weights.
      ice_coverage = ice_fraction.
    * lava: 1 - land_fraction in the lava regime (Teq >= 1000 K); a few per
      cent scaled by volcanism for tidally heated worlds below that.
    * none: liquid_level = 0.  Below 250 K the would-be liquid is frozen, so
      ice_coverage = ice_fraction + (1 - land_fraction)(1 - ice_fraction),
      which leaves the same bare-land share as ``surface``.

This module also owns :func:`equilibrium_temperature`, which every estimator's
temperature input goes through.
"""

from __future__ import annotations

import hashlib
import math
import random
from dataclasses import dataclass

from .colors import RGB, mix_palette
from .surface import SurfaceParams

GENOME_VERSION = 1

ARCHETYPES: tuple[str, ...] = (
    "airless_rock", "desert", "temperate", "ocean", "ice", "lava",
)

PARAM_NAMES: tuple[str, ...] = (
    "continent_scale", "continent_octaves", "continent_gain", "continent_lacunarity",
    "warp_strength", "warp_scale", "ridge_strength", "ridge_scale",
    "ridge_sharpness", "mountain_coverage", "height_contrast", "bump_strength",
    "crater_density", "crater_scale", "crater_depth", "crater_erosion",
    "dune_strength", "dune_scale", "flow_direction", "flow_stretch",
    "crack_amount", "crack_scale", "crack_width", "crack_emission",
    "crack_color_r", "crack_color_g", "crack_color_b", "volcanism",
    "liquid_level", "liquid_type", "liquid_roughness", "liquid_scatter",
    "liquid_deep_r", "liquid_deep_g", "liquid_deep_b", "shoreline_width",
    "ice_coverage", "ice_edge_noise", "snow_line", "detail_strength",
)

LIQUID_NONE, LIQUID_WATER, LIQUID_LAVA, LIQUID_HYDROCARBON = 0, 1, 2, 3

# name: (min, max, log_blend, then (centre, spread) per archetype in
# ARCHETYPES order). Spread is the half-width of the seeded jitter. Rows marked
# "physics" are recomputed in estimate(); their archetype values are not used
# or only seed the result.
_TABLE: dict[str, tuple] = {
    #                        min    max   log    airless        desert         temperate      ocean          ice            lava
    "continent_scale":      (0.5,   6.0,  True,  (2.4, 0.9),    (1.8, 0.7),    (1.6, 0.7),    (2.6, 1.1),    (2.0, 0.8),    (2.2, 0.9)),
    "continent_octaves":    (3.0,   8.0,  False, (6.0, 1.2),    (5.5, 1.2),    (6.5, 1.2),    (6.0, 1.2),    (5.5, 1.2),    (6.0, 1.2)),
    "continent_gain":       (0.30,  0.70, False, (0.55, 0.07),  (0.47, 0.07),  (0.52, 0.07),  (0.50, 0.07),  (0.46, 0.07),  (0.55, 0.07)),
    "continent_lacunarity": (1.7,   2.6,  False, (2.15, 0.2),   (2.0, 0.2),    (2.05, 0.2),   (2.05, 0.2),   (2.0, 0.2),    (2.2, 0.2)),
    "warp_strength":        (0.0,   1.5,  False, (0.15, 0.12),  (0.45, 0.25),  (0.65, 0.3),   (0.8, 0.35),   (0.4, 0.25),   (0.9, 0.35)),
    "warp_scale":           (0.5,   6.0,  True,  (2.0, 0.7),    (1.8, 0.7),    (2.0, 0.8),    (2.4, 1.0),    (1.6, 0.6),    (2.6, 1.0)),
    "ridge_strength":       (0.0,   1.0,  False, (0.25, 0.18),  (0.35, 0.2),   (0.55, 0.25),  (0.3, 0.2),    (0.3, 0.2),    (0.55, 0.25)),
    "ridge_scale":          (1.0,  12.0,  True,  (4.0, 1.5),    (3.2, 1.3),    (3.5, 1.4),    (4.5, 1.8),    (5.0, 2.0),    (4.0, 1.7)),
    "ridge_sharpness":      (1.0,   4.0,  False, (1.8, 0.5),    (2.0, 0.6),    (2.4, 0.7),    (2.0, 0.6),    (1.7, 0.5),    (2.8, 0.7)),
    "mountain_coverage":    (0.0,   1.0,  False, (0.3, 0.18),   (0.25, 0.15),  (0.35, 0.18),  (0.15, 0.1),   (0.2, 0.14),   (0.45, 0.2)),
    "height_contrast":      (0.3,   2.0,  False, (1.1, 0.25),   (0.85, 0.25),  (1.15, 0.25),  (0.9, 0.25),   (0.7, 0.2),    (1.25, 0.3)),
    "bump_strength":        (0.0,   1.0,  False, (0.75, 0.15),  (0.45, 0.15),  (0.5, 0.15),   (0.3, 0.12),   (0.35, 0.15),  (0.65, 0.18)),
    "crater_density":       (0.0,   1.0,  False, (0.75, 0.2),   (0.15, 0.12),  (0.03, 0.03),  (0.01, 0.01),  (0.2, 0.18),   (0.05, 0.05)),
    "crater_scale":         (2.0,  24.0,  True,  (7.0, 3.5),    (8.0, 3.5),    (9.0, 3.5),    (10.0, 3.5),   (8.0, 3.5),    (8.0, 3.5)),
    "crater_depth":         (0.0,   1.0,  False, (0.65, 0.2),   (0.35, 0.18),  (0.25, 0.12),  (0.2, 0.1),    (0.3, 0.18),   (0.3, 0.15)),
    "crater_erosion":       (0.0,   1.0,  False, (0.2, 0.18),   (0.65, 0.2),   (0.85, 0.12),  (0.9, 0.08),   (0.5, 0.25),   (0.75, 0.2)),
    "dune_strength":        (0.0,   1.0,  False, (0.0, 0.0),    (0.7, 0.25),   (0.08, 0.08),  (0.0, 0.0),    (0.03, 0.03),  (0.0, 0.0)),
    "dune_scale":           (5.0,  60.0,  True,  (25.0, 8.0),   (24.0, 11.0),  (28.0, 9.0),   (30.0, 8.0),   (30.0, 8.0),   (25.0, 8.0)),
    "flow_direction":       (0.0,   6.2832, False, (0.0, 0.0),  (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0)),    # physics
    "flow_stretch":         (1.0,   6.0,  True,  (1.1, 0.1),    (2.4, 1.0),    (1.6, 0.5),    (2.0, 0.8),    (1.6, 0.6),    (2.8, 1.2)),
    "crack_amount":         (0.0,   1.0,  False, (0.06, 0.06),  (0.12, 0.1),   (0.04, 0.04),  (0.02, 0.02),  (0.6, 0.3),    (0.65, 0.22)),
    "crack_scale":          (1.0,  16.0,  True,  (5.0, 2.0),    (6.0, 2.5),    (6.0, 2.0),    (6.0, 2.0),    (4.0, 2.0),    (4.5, 2.0)),
    "crack_width":          (0.005, 0.2,  True,  (0.025, 0.01), (0.02, 0.01),  (0.02, 0.008), (0.02, 0.008), (0.035, 0.022), (0.05, 0.028)),
    "crack_emission":       (0.0,   4.0,  False, (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (2.2, 0.8)),    # physics
    "crack_color_r":        (0.0,   1.0,  False, (0.05, 0.02),  (0.12, 0.05),  (0.06, 0.03),  (0.03, 0.02),  (0.12, 0.08),  (1.0, 0.0)),
    "crack_color_g":        (0.0,   1.0,  False, (0.045, 0.02), (0.06, 0.03),  (0.05, 0.02),  (0.06, 0.03),  (0.22, 0.1),   (0.25, 0.0)),
    "crack_color_b":        (0.0,   1.0,  False, (0.04, 0.02),  (0.03, 0.02),  (0.04, 0.02),  (0.12, 0.05),  (0.4, 0.15),   (0.03, 0.0)),
    "volcanism":            (0.0,   1.0,  False, (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (0.0, 0.0),    (1.0, 0.0)),    # physics
    "liquid_level":         (0.0,   1.0,  False, (0.0, 0.0),    (0.15, 0.1),   (0.6, 0.15),   (0.9, 0.08),   (0.5, 0.2),    (0.3, 0.15)),   # physics
    "liquid_type":          (0.0,   3.0,  False, (0.0, 0.0),    (1.0, 0.0),    (1.0, 0.0),    (1.0, 0.0),    (1.0, 0.0),    (2.0, 0.0)),    # physics
    "liquid_roughness":     (0.02,  1.0,  False, (0.3, 0.1),    (0.25, 0.1),   (0.15, 0.08),  (0.2, 0.1),    (0.12, 0.06),  (0.65, 0.15)),
    "liquid_scatter":       (0.0,   1.0,  False, (0.3, 0.1),    (0.55, 0.2),   (0.45, 0.18),  (0.35, 0.18),  (0.25, 0.12),  (0.05, 0.05)),
    "liquid_deep_r":        (0.0,   1.0,  False, (0.01, 0.005), (0.03, 0.02),  (0.006, 0.004), (0.003, 0.002), (0.01, 0.008), (0.5, 0.0)),
    "liquid_deep_g":        (0.0,   1.0,  False, (0.02, 0.01),  (0.09, 0.04),  (0.04, 0.025), (0.025, 0.018), (0.05, 0.025), (0.05, 0.0)),
    "liquid_deep_b":        (0.0,   1.0,  False, (0.05, 0.02),  (0.10, 0.05),  (0.14, 0.05),  (0.11, 0.05),  (0.13, 0.05),  (0.005, 0.0)),
    "shoreline_width":      (0.001, 0.2,  True,  (0.02, 0.008), (0.05, 0.025), (0.03, 0.015), (0.02, 0.01),  (0.035, 0.018), (0.015, 0.008)),
    "ice_coverage":         (0.0,   1.0,  False, (0.0, 0.0),    (0.0, 0.0),    (0.08, 0.04),  (0.06, 0.04),  (0.85, 0.1),   (0.0, 0.0)),    # physics
    "ice_edge_noise":       (0.0,   1.0,  False, (0.35, 0.15),  (0.35, 0.15),  (0.5, 0.2),    (0.4, 0.2),    (0.6, 0.25),   (0.3, 0.1)),
    "snow_line":            (0.0,   1.0,  False, (0.0, 0.08),   (0.08, 0.08),  (0.0, 0.1),    (0.02, 0.08),  (-0.1, 0.1),   (0.0, 0.0)),    # offset on a Teq curve
    "detail_strength":      (0.0,   1.0,  False, (0.7, 0.18),   (0.4, 0.18),   (0.5, 0.18),   (0.3, 0.15),   (0.4, 0.18),   (0.65, 0.2)),
}

assert tuple(_TABLE) == PARAM_NAMES, "genome table is out of order"

# Molten-rock glow, linear RGB, by temperature (K): dark red -> orange-yellow.
_LAVA_RAMP: list[tuple[float, RGB]] = [
    (900.0,  (0.25, 0.010, 0.000)),
    (1200.0, (0.70, 0.050, 0.004)),
    (1600.0, (1.00, 0.180, 0.012)),
    (2200.0, (1.00, 0.420, 0.045)),
    (3000.0, (1.00, 0.650, 0.160)),
]
_HYDROCARBON_DEEP: RGB = (0.045, 0.022, 0.006)

_T_DEFAULT = 288.0   # matches surface/clouds when nothing is derivable


@dataclass(frozen=True)
class Genome:
    archetype: str
    atmosphere_factor: float     # 0 airless .. 1 thick, as used in the weights
    weights: dict[str, float]
    params: tuple[float, ...]    # in PARAM_NAMES order


def _pos(x) -> float | None:
    """``x`` as a finite positive float, else None."""
    if x is None:
        return None
    x = float(x)
    return x if math.isfinite(x) and x > 0 else None


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def _smooth(edge0: float, edge1: float, x: float) -> float:
    t = _clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def equilibrium_temperature(row) -> tuple[float | None, str]:
    """Return (teq_K, source) for a catalogue row.

    ``source`` is "measured" (pl_eqt), "derived" (from insolation, or from
    stellar luminosity and orbit, Bond albedo 0.3) or "default" (nothing
    usable; teq is None so each estimator keeps its own default).
    """
    teq = _pos(row.get("pl_eqt"))
    if teq is not None:
        return teq, "measured"

    insol = _pos(row.get("pl_insol"))
    if insol is None:
        lum = None
        st_lum = row.get("st_lum")          # log10(L/Lsun), may be negative
        if st_lum is not None and math.isfinite(st_lum):
            lum = 10.0 ** float(st_lum)
        else:
            rad, teff = _pos(row.get("st_rad")), _pos(row.get("st_teff"))
            if rad is not None and teff is not None:
                lum = rad ** 2 * (teff / 5772.0) ** 4

        a = _pos(row.get("pl_orbsmax"))
        if a is None:
            per, mass = _pos(row.get("pl_orbper")), _pos(row.get("st_mass"))
            if per is not None and mass is not None:
                a = (mass * (per / 365.25) ** 2) ** (1.0 / 3.0)
        if lum is not None and a is not None:
            insol = _pos(lum / a ** 2)

    if insol is None:
        return None, "default"
    return round(255.0 * insol ** 0.25, 1), "derived"


def _atmosphere_factor(present: bool, teq: float, teq_known: bool,
                       pl_masse: float | None, pl_rade: float | None,
                       st_teff: float | None) -> float:
    """0 (airless) .. 1 (thick), smooth. Heavily irradiated light planets,
    especially around red dwarfs, are treated as mostly stripped even though
    the simpler presence test in ``atmosphere`` keeps them. Bodies with an
    escape velocity well above Earth's need 100x more irradiation."""
    if not present:
        return 0.0
    mass, rad = _pos(pl_masse), _pos(pl_rade)
    v_esc = math.sqrt(mass / rad) if mass and rad else (rad or 1.0)
    factor = 0.45 + 0.55 * _smooth(0.35, 1.0, v_esc)
    if teq_known:
        teff = _pos(st_teff) or 5772.0
        activity = 1.0 + 9.0 * (1.0 - _smooth(2600.0, 4500.0, teff))
        stress = activity * (teq / 255.0) ** 4 / max(v_esc, 0.1) ** 4
        shield = 2.0 * _smooth(1.2, 2.0, v_esc)       # in dex
        factor *= 1.0 - 0.9 * _smooth(math.log10(8.0) + shield,
                                      math.log10(60.0) + shield,
                                      math.log10(stress))
    return factor


def _tidal_heating(pl_orbper: float | None,
                   pl_orbeccen: float | None) -> float:
    per, ecc = _pos(pl_orbper), _pos(pl_orbeccen)
    if per is None or ecc is None:
        return 0.0
    return (ecc / (ecc + 0.03)) * math.exp(-(per / 8.0) ** 2)


def _weights(teq: float, atm: float, tidal: float, wet: float,
             pl_dens: float | None, size: float,
             rng: random.Random) -> dict[str, float]:
    dens = _pos(pl_dens)
    low = 0.0 if dens is None else 1.0 - _smooth(2.5, 5.0, dens)
    high = 0.0 if dens is None else _smooth(5.5, 8.0, dens)
    small = 1.0 - _smooth(0.5, 1.1, size)

    molten = _smooth(850.0, 1300.0, teq)
    solid = 1.0 - molten
    icy = 1.0 - _smooth(200.0, 285.0, teq)
    mild = _smooth(185.0, 250.0, teq) * (1.0 - _smooth(320.0, 410.0, teq))
    warm = _smooth(290.0, 390.0, teq)
    dry = 1.0 - wet

    raw = {
        # Dense rock is only bare if the atmosphere is thin.
        "airless_rock": solid * (0.04 + 3.0 * (1.0 - atm) ** 2
                                 + 0.9 * high * (1.0 - atm) ** 2
                                 + 0.3 * small),
        "desert": solid * atm * (1.6 * warm + 6.0 * mild * dry ** 4),
        "temperate": solid * atm * mild * (0.2 + 3.0 * wet * dry)
                     * (1.0 - 0.6 * low),
        "ocean": solid * atm * mild * (2.5 * wet ** 3 + 2.0 * low),
        "ice": solid * icy * (1.3 + 1.5 * low) * (1.0 - 0.5 * high),
        "lava": 12.0 * molten + 0.8 * tidal ** 2,
    }
    for name in ARCHETYPES:
        raw[name] *= math.exp(0.8 * (rng.random() - 0.5))
    total = sum(raw.values())
    return {name: raw[name] / total for name in ARCHETYPES}


def _blend(weights: dict[str, float], rng: random.Random) -> dict[str, float]:
    """Weighted centre + jitter for every parameter, clamped to its range."""
    out = {}
    for name, (lo, hi, log_blend, *cells) in _TABLE.items():
        w = [weights[a] for a in ARCHETYPES]
        spread = sum(wi * s for wi, (_, s) in zip(w, cells))
        u = 2.0 * rng.random() - 1.0
        if log_blend:
            centre = math.exp(sum(wi * math.log(c)
                                  for wi, (c, _) in zip(w, cells)))
            value = centre * math.exp(u * math.log1p(spread / centre))
        else:
            value = sum(wi * c for wi, (c, _) in zip(w, cells)) + u * spread
        out[name] = _clamp(value, lo, hi)
    return out


def _liquid_type(teq: float, atm: float, dominant: str) -> int:
    if teq >= 1000.0 or dominant == "lava":
        return LIQUID_LAVA
    if dominant == "airless_rock" or atm <= 0.2:
        return LIQUID_NONE
    if 75.0 <= teq < 125.0:
        return LIQUID_HYDROCARBON
    if 185.0 <= teq < 400.0:
        return LIQUID_WATER
    return LIQUID_NONE


def estimate(name: str,
             teq: float | None,
             surface: SurfaceParams,
             atmosphere_present: bool,
             pl_dens: float | None,
             pl_masse: float | None,
             pl_rade: float | None,
             pl_orbper: float | None,
             pl_orbeccen: float | None,
             st_teff: float | None) -> Genome:
    """Genome for one solid planet. ``teq`` is None when unknown."""
    teq_known = teq is not None
    t = teq if teq_known else _T_DEFAULT
    rng = random.Random(
        int.from_bytes(hashlib.sha1((name + ":genome").encode("utf-8")).digest(),
                       "big"))

    mass = _pos(pl_masse)
    size = _pos(pl_rade) or (mass ** 0.28 if mass else 1.0)
    atm = _atmosphere_factor(atmosphere_present, t, teq_known,
                             pl_masse, pl_rade, st_teff)
    tidal = _tidal_heating(pl_orbper, pl_orbeccen)
    wet = _clamp(1.0 - surface.land_fraction + 0.5 * (rng.random() - 0.5),
                 0.0, 1.0)

    weights = _weights(t, atm, tidal, wet, pl_dens, size, rng)
    dominant = max(ARCHETYPES, key=weights.__getitem__)
    p = _blend(weights, rng)

    p["continent_octaves"] = float(round(p["continent_octaves"]))
    p["flow_direction"] = rng.random() * 2.0 * math.pi

    # ---- volcanism ----
    heat = _smooth(750.0, 1500.0, t)
    volcanism = 1.0 - (1.0 - heat) * (1.0 - tidal)
    volcanism = _clamp(volcanism + 0.12 * rng.random() ** 2, 0.0, 1.0)
    p["volcanism"] = volcanism

    # ---- surface processes ----
    molten = _smooth(850.0, 1300.0, t)
    p["crater_density"] *= ((1.0 - 0.85 * atm) * (1.0 - 0.9 * molten)
                            * (1.0 - 0.7 * volcanism))
    p["dune_strength"] *= min(1.0, 1.4 * atm) * (1.0 - molten)

    # ---- cracks: molten glow on hot / volcanic worlds, never on ice ----
    glow = _smooth(0.25, 0.8, volcanism)
    if t < 250.0 and dominant != "lava":
        glow = 0.0
    lava_t = max(t, 1100.0 + 500.0 * volcanism)
    lava_rgb = mix_palette(_LAVA_RAMP, lava_t)
    if glow > 0.0:
        p["crack_amount"] = max(p["crack_amount"], 0.7 * glow)
        # A dominant-lava blend leaves a warm tint behind; replace it outright.
        k = _smooth(0.0, 0.3, glow)
        for i, ch in enumerate("rgb"):
            key = "crack_color_" + ch
            p[key] += (lava_rgb[i] - p[key]) * k
    elif dominant == "ice" or t < 250.0:
        p["crack_color_b"] = max(p["crack_color_b"], p["crack_color_r"] * 1.5)
    else:
        # No glow: the crack is just dark rock, whatever the lava weight was.
        for ch in "rgb":
            p["crack_color_" + ch] = min(p["crack_color_" + ch], 0.12)
    p["crack_emission"] = _clamp(
        glow * (1.0 + 2.0 * _smooth(900.0, 2200.0, lava_t))
        * (0.7 + 0.6 * rng.random()), 0.0, 4.0)

    # ---- liquid and ice (see module docstring) ----
    liquid = _liquid_type(t, atm, dominant)
    land, ice = surface.land_fraction, surface.ice_fraction
    level = 1.0 - land
    if liquid == LIQUID_WATER:
        level += ((1.0 - level) * 0.6 * weights["ocean"]
                  - level * 0.6 * (weights["desert"] + weights["airless_rock"]))
    elif liquid == LIQUID_LAVA:
        if t < 1000.0:
            level = 0.04 + 0.22 * volcanism
        deep = mix_palette(_LAVA_RAMP, lava_t - 200.0)
        for i, ch in enumerate("rgb"):
            p["liquid_deep_" + ch] = deep[i]
        p["liquid_roughness"] = 0.5 + 0.35 * rng.random()
        p["liquid_scatter"] = 0.0
    elif liquid == LIQUID_HYDROCARBON:
        for i, ch in enumerate("rgb"):
            p["liquid_deep_" + ch] = _HYDROCARBON_DEEP[i] * (0.7 + 0.6 * rng.random())
        p["liquid_roughness"] = 0.03 + 0.1 * rng.random()
    else:
        level = 0.0
        if t < 250.0:
            ice = ice + (1.0 - land) * (1.0 - ice)
    p["liquid_type"] = float(liquid)
    p["liquid_level"] = _clamp(level, 0.0, 1.0)
    p["ice_coverage"] = _clamp(ice, 0.0, 1.0)

    # Snow line: height above which peaks are white. 0 = everywhere, 1 = never.
    snow = _smooth(190.0, 340.0, t) + p["snow_line"]
    p["snow_line"] = 1.0 if atm <= 0.2 and t >= 250.0 else _clamp(snow, 0.0, 1.0)

    params = tuple(float(f"{p[n]:.4g}") for n in PARAM_NAMES)
    return Genome(dominant,
                  round(atm, 4),
                  {a: round(weights[a], 4) for a in ARCHETYPES},
                  params)
