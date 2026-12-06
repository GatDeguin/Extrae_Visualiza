"""Geometry shared by the CPU and browser capture verification paths."""

from fractions import Fraction
from math import sqrt


def square_pixel_size(width: int, height: int, aspect: Fraction) -> tuple[int, int]:
    if aspect == 1:
        return width, height
    # Expand the narrower physical axis when possible. Bound growth for unusual SAR metadata.
    display_width = width * max(1, aspect)
    display_height = height * max(1, 1 / aspect)
    longest = max(4096, width, height)
    scale = min(1, longest / max(display_width, display_height),
                sqrt((2 * width * height) / (display_width * display_height)))
    return max(1, round(display_width * scale)), max(1, round(display_height * scale))
