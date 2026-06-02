"""Color utilities.

* ``teff_to_rgb`` -- Planckian blackbody temperature -> linear sRGB.
* ``spectype_to_rgb`` -- coarse fallback when Teff is missing.
* ``lerp_rgb``, ``mix_palette`` -- small helpers for palette blending.

Colors throughout the pipeline are *linear sRGB in [0, 1]*. The renderer
gamma-corrects on output. Never write gamma-encoded sRGB to the JSON.
"""

from __future__ import annotations

import math
from typing import Sequence

RGB = tuple[float, float, float]


def _clamp01(x: float) -> float:
    return 0.0 if x < 0.0 else (1.0 if x > 1.0 else x)


def _srgb_encode(c: float) -> float:
    """Linear -> gamma-encoded sRGB (not used here directly; kept for tests)."""
    return 12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055


def _srgb_decode(c: float) -> float:
    """Gamma-encoded sRGB -> linear."""
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


# ---------------------------------------------------------------------------
# Blackbody Teff -> RGB
# ---------------------------------------------------------------------------
# Tanner Helland's piecewise approximation, then sRGB-decoded to linear.
# Valid roughly 1000..40000 K which covers all realistic stellar Teff.
#
# Source (algorithm in 8-bit sRGB):
#   https://tannerhelland.com/2012/09/18/convert-temperature-rgb-algorithm-code.html
# We adapt it to return linear-sRGB floats so it composes with the rest of
# the renderer's color pipeline.


def teff_to_rgb(teff_k: float) -> RGB:
    """Convert stellar effective temperature in Kelvin to linear sRGB.

    Returns a tuple of 3 floats in [0, 1].
    """
    t = max(1000.0, min(40000.0, teff_k)) / 100.0

    # Red
    if t <= 66.0:
        r = 255.0
    else:
        r = 329.698727446 * ((t - 60.0) ** -0.1332047592)

    # Green
    if t <= 66.0:
        g = 99.4708025861 * math.log(t) - 161.1195681661
    else:
        g = 288.1221695283 * ((t - 60.0) ** -0.0755148492)

    # Blue
    if t >= 66.0:
        b = 255.0
    elif t <= 19.0:
        b = 0.0
    else:
        b = 138.5177312231 * math.log(t - 10.0) - 305.0447927307

    # Clamp 0..255, normalize, and srgb-decode to linear.
    rn = _clamp01(r / 255.0)
    gn = _clamp01(g / 255.0)
    bn = _clamp01(b / 255.0)
    return (_srgb_decode(rn), _srgb_decode(gn), _srgb_decode(bn))


# ---------------------------------------------------------------------------
# Spectral-type fallback
# ---------------------------------------------------------------------------
# Coarse hardcoded colors (linear sRGB) by Morgan-Keenan letter class.
# Used when st_teff is null and st_spectype is "G2V" etc.

_SPECTYPE_COLORS: dict[str, RGB] = {
    "O": (0.435, 0.555, 1.000),   # blue
    "B": (0.620, 0.700, 1.000),   # blue-white
    "A": (0.870, 0.890, 1.000),   # white
    "F": (1.000, 0.960, 0.870),   # yellow-white
    "G": (1.000, 0.870, 0.600),   # yellow (Sun ~ G2V)
    "K": (1.000, 0.680, 0.380),   # orange
    "M": (1.000, 0.420, 0.180),   # red
    "L": (0.700, 0.220, 0.090),   # brown dwarf
    "T": (0.450, 0.100, 0.060),
    "Y": (0.300, 0.080, 0.050),
}


def spectype_to_rgb(spectype: str | None) -> RGB | None:
    """Return a linear-sRGB color for a spectral-type string like 'G2V'.

    Returns ``None`` if the string can't be parsed.
    """
    if not spectype:
        return None
    s = str(spectype).strip()
    if not s:
        return None
    letter = s[0].upper()
    return _SPECTYPE_COLORS.get(letter)


# ---------------------------------------------------------------------------
# Palette helpers
# ---------------------------------------------------------------------------

def lerp_rgb(a: RGB, b: RGB, t: float) -> RGB:
    t = _clamp01(t)
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    )


def mix_palette(stops: Sequence[tuple[float, RGB]], x: float) -> RGB:
    """Piecewise-linear interpolation across a sorted list of (pos, color)
    stops. ``x`` is clamped to the stop range."""
    if not stops:
        return (0.5, 0.5, 0.5)
    if x <= stops[0][0]:
        return stops[0][1]
    if x >= stops[-1][0]:
        return stops[-1][1]
    for i in range(len(stops) - 1):
        x0, c0 = stops[i]
        x1, c1 = stops[i + 1]
        if x0 <= x <= x1:
            t = (x - x0) / (x1 - x0) if x1 > x0 else 0.0
            return lerp_rgb(c0, c1, t)
    return stops[-1][1]
