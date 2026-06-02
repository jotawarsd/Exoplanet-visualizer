"""Terrestrial vs gaseous classification.

Decision order (density preferred when available because it directly
distinguishes the two regimes; radius is a fallback):

    1. If density is known:
       - rho > 3.5 g/cm^3   -> "terrestrial"
       - rho < 1.5 g/cm^3   -> "gaseous"
       - in between         -> blended (mostly sub-Neptune ambiguity)

    2. Else if radius (Earth units) is known:
       - R < 1.6 R_e        -> "terrestrial"
       - R > 2.0 R_e        -> "gaseous"
       - in between         -> blended

    3. Else -> "unknown" (renderer falls back to terrestrial w/ flag)

``gaseous_blend`` is a 0..1 weight the shader uses to interpolate between
the terrestrial and gaseous surface paths.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import math

Classification = Literal["terrestrial", "gaseous", "unknown"]


@dataclass(frozen=True)
class ClassifyResult:
    classification: Classification
    gaseous_blend: float          # 0 = pure terrestrial, 1 = pure gaseous
    confidence: float             # 0..1, low when only fallback was used


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    """Hermite smoothstep, clamped."""
    if edge0 == edge1:
        return 0.0 if x < edge0 else 1.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def classify(pl_dens: float | None,
             pl_rade: float | None) -> ClassifyResult:
    """Return classification + smooth gaseous blend.

    NaN-safe: pass floats or None; NaN compares as not-finite and is
    treated as missing.
    """
    def _has(x: float | None) -> bool:
        return x is not None and math.isfinite(x)

    if _has(pl_dens):
        # gaseous below 1.5, terrestrial above 3.5
        blend = 1.0 - _smoothstep(1.5, 3.5, pl_dens)  # type: ignore[arg-type]
        if blend > 0.85:
            cls: Classification = "gaseous"
        elif blend < 0.15:
            cls = "terrestrial"
        else:
            cls = "terrestrial" if blend < 0.5 else "gaseous"
        return ClassifyResult(cls, blend, confidence=0.95)

    if _has(pl_rade):
        # terrestrial below 1.6 R_e, gaseous above 2.0 R_e
        blend = _smoothstep(1.6, 2.0, pl_rade)  # type: ignore[arg-type]
        if blend > 0.85:
            cls = "gaseous"
        elif blend < 0.15:
            cls = "terrestrial"
        else:
            cls = "terrestrial" if blend < 0.5 else "gaseous"
        return ClassifyResult(cls, blend, confidence=0.70)

    # Nothing to go on. Treat as terrestrial with very low confidence so
    # the renderer at least shows something.
    return ClassifyResult("unknown", gaseous_blend=0.0, confidence=0.0)
