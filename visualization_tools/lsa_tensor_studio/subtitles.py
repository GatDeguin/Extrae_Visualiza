"""Subtitle display tracks for a point package, independent of corpus labels."""

from __future__ import annotations

import ast
from bisect import bisect_left
import csv
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
import re

from . import library, packages


SUBTITLE_SCHEMA = "lsa-studio-subtitles/1"
LSAT_META = Path(__file__).resolve().parents[2] / "data" / "lsa_t_official_release" / "meta.csv"
LSAT_META_SHA256 = "8944ff9338828e592201e6a0649c77f3fc12d9bbd1fbc626f7570c37e2eb1287"
EDITORIAL_CLOCK_TOLERANCE_US = 100_000
CLOCK = re.compile(r"(?:(?P<hours>[0-9]{2,}):)?(?P<minutes>[0-9]{2}):(?P<seconds>[0-9]{2})[.,](?P<ms>[0-9]{3})")
TIMING_LINE = re.compile(r"([^ \t]+)[ \t]*-->[ \t]*([^ \t]+)(?:[ \t]+.*)?")
INLINE_CLOCK = re.compile(r"<(?:[0-9]{2,}:)?[0-9]{2}:[0-9]{2}[.,][0-9]{3}>")


class CueText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "br":
            self.parts.append("\n")

    def handle_data(self, data):
        self.parts.append(data)


def _format_name(format: str) -> str:
    if not isinstance(format, str):
        raise ValueError("El formato de subtítulo debe ser SRT o WebVTT.")
    name = format.lower().strip().lstrip(".")
    if name == "webvtt":
        name = "vtt"
    if name not in {"vtt", "srt"}:
        raise ValueError("El formato de subtítulo debe ser SRT o WebVTT.")
    return name


def _timestamp_us(value: str, kind: str) -> int:
    match = CLOCK.fullmatch(value)
    if not match or (kind == "srt" and match["hours"] is None):
        raise ValueError(f"reloj inválido: {value}")
    hours = int(match["hours"] or 0)
    minutes, seconds, millis = (int(match[key]) for key in ("minutes", "seconds", "ms"))
    if minutes >= 60 or seconds >= 60:
        raise ValueError(f"reloj fuera de rango: {value}")
    return ((hours * 3600 + minutes * 60 + seconds) * 1000 + millis) * 1000


def parse_cues(text: str, format: str, offset_ms: int = 0) -> list[dict]:
    """Read plain-language cues with signed offsets and half-open intervals."""
    kind = _format_name(format)
    if type(offset_ms) is not int:
        raise ValueError("El desplazamiento de subtítulos requiere milisegundos enteros.")
    if not isinstance(text, str):
        raise ValueError("El archivo de subtítulos debe ser texto UTF-8.")
    source = text.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not source:
        return []
    adjust = offset_ms * 1000
    cues = []
    for number, block in enumerate(re.split(r"\n[ \t]*\n(?:[ \t]*\n)*", source), start=1):
        lines = block.split("\n")
        first = lines[0].strip()
        if kind == "vtt":
            if number == 1 and re.fullmatch(r"WEBVTT(?:[ \t]+.*)?", first):
                if any("-->" in line for line in lines):
                    raise ValueError("El encabezado WebVTT debe estar separado del primer bloque.")
                continue
            if re.fullmatch(r"NOTE(?:[ \t]+.*)?", first) or first in {"STYLE", "REGION"}:
                continue
        line_index = 0 if "-->" in first else 1
        candidate = lines[line_index].strip() if line_index < len(lines) else ""
        timing = TIMING_LINE.fullmatch(candidate) if candidate.count("-->") == 1 else None
        if not timing:
            raise ValueError(f"Reloj de subtítulos malformado en el bloque {number}.")
        try:
            begin, end = (_timestamp_us(value, kind) for value in timing.groups())
        except ValueError as error:
            raise ValueError(f"Subtítulos, bloque {number}: {error}.") from error
        if end <= begin:
            raise ValueError(f"El fin del bloque {number} debe superar su inicio.")
        parser = CueText()
        try:
            parser.feed(INLINE_CLOCK.sub("", "\n".join(lines[line_index + 1:])))
            parser.close()
        except AssertionError as error:
            raise ValueError(f"Marcado de subtítulos inválido en el bloque {number}.") from error
        body = "".join(parser.parts).strip()
        if body:
            cues.append({"start_us": begin + adjust, "end_us": end + adjust, "text": body})
    return sorted(cues, key=lambda item: item["start_us"])


def _published_row(package: packages.Package) -> dict | None:
    row = package.dataset_row()
    catalog_row = library.index(package.path.parent).get(package.path.name, {})
    if row is None or library.is_isolated(row) or library.is_isolated(catalog_row):
        return None
    return row if isinstance(row.get("text"), str) and row["text"].strip() else None


@lru_cache(maxsize=2)
def official_cues(path: Path, modified: int, size: int) -> dict[str, str]:
    if packages.sha256(path) != LSAT_META_SHA256:
        return {}
    with path.open(encoding="utf-8-sig", newline="") as handle:
        result = {}
        for row in csv.DictReader(handle):
            if row["id"] in result:
                return {}
            result[row["id"]] = row["splits"]
        return result


def match_editorial_cues(raw: str, reference: str, windows: list[tuple[int, int]]) -> list[str] | None:
    if len(windows) < 2 or len(raw) > 16_384:
        return None
    try:
        parts = ast.literal_eval(raw)
        if not isinstance(parts, (list, tuple)) or len(parts) != len(windows):
            return None
        labels = [part[0] for part in parts if isinstance(part, (list, tuple)) and len(part) == 3
                  and isinstance(part[0], str) and part[0].strip()]
        if len(labels) != len(parts) or " ".join(" ".join(labels).split()) != " ".join(reference.split()):
            return None
        times = [(round(float(a) * 1e6), round(float(b) * 1e6)) for _, a, b in parts]
    except (ValueError, SyntaxError, TypeError, IndexError, OverflowError, RecursionError):
        return None
    if any(a >= b for a, b in times) or times != sorted(times):
        return None
    offset = windows[0][0] - times[0][0]
    for verified, editorial in zip(windows, times, strict=True):
        if any(abs(i - (j + offset)) > EDITORIAL_CLOCK_TOLERANCE_US for i, j in zip(verified, editorial)):
            return None
    return labels


def official_parts(package: packages.Package, row: dict, windows: list[tuple[int, int]]) -> list[str] | None:
    source = package.data["source"]
    status = (source.get("identity") or {}).get("status")
    metadata = LSAT_META if LSAT_META.is_file() else package.path.parent.parent / "lsa_t_official_release" / "meta.csv"
    if (len(windows) < 2 or status not in {"roi_de_recibo", "historico_acreditado_por_muestra"}
            or not source.get("sha256") or row.get("source_video_sha256") != source["sha256"]
            or not metadata.is_file()):
        return None
    stat = metadata.stat()
    raw = official_cues(metadata, stat.st_mtime_ns, stat.st_size).get(row.get("clip_id"))
    return match_editorial_cues(raw, row["text"], windows) if raw else None


def _published_track(package: packages.Package) -> dict | None:
    row = _published_row(package)
    if row is None:
        return None
    indices: list[int] = []
    times: list[int] = []
    for _, arrays in package.chunks():
        indices.extend(arrays["frame_index"].tolist())
        times.extend(arrays["timestamp_us"].tolist())

    spans = row.get("published_spans")
    timing = "whole_turn" if spans is None or spans == [] else "published_spans"
    # The package clocks observed frame starts. A one-microsecond exclusive
    # boundary includes the last observed frame without estimating a duration.
    last_boundary = times[-1] + 1
    if timing == "whole_turn":
        windows = [(times[0], last_boundary)]
    else:
        if not isinstance(spans, list):
            raise ValueError("Los intervalos publicados deben ser una lista.")
        windows = []
        for span in spans:
            if (not isinstance(span, list) or len(span) != 2
                    or any(type(value) is not int for value in span) or not 0 <= span[0] < span[1]):
                raise ValueError("Intervalo inválido de índices de cuadro del subtítulo publicado.")
            first, stop = (bisect_left(indices, frame) for frame in span)
            if first < stop:
                windows.append((times[first], times[stop] if stop < len(times) else last_boundary))
    windows.sort()
    parts = official_parts(package, row, windows)
    labels = parts if parts else [row["text"]] * len(windows)
    cues = [{"start_us": begin, "end_us": end, "text": text} for (begin, end), text in zip(windows, labels)]
    return {
        "schema": SUBTITLE_SCHEMA, "source": "published", "name": "Subtítulo de referencia",
        "format": "dataset", "offset_ms": 0, "timing": timing,
        "provenance": row.get("provenance"), "cues": cues,
        "editorial_parts": bool(parts),
    }


def published_cues(package: packages.Package) -> list[dict]:
    track = _published_track(package)
    return track["cues"] if track else []


def read_sidecar(path: Path) -> dict | None:
    for kind in ("vtt", "srt"):
        candidate = path.with_suffix("." + kind)
        if candidate.is_file():
            return {
                "schema": SUBTITLE_SCHEMA, "source": "sidecar", "name": candidate.name,
                "format": kind, "offset_ms": 0,
                "cues": parse_cues(candidate.read_text(encoding="utf-8-sig"), kind),
            }
    return None


def get_subtitles(package: packages.Package) -> dict:
    attached = package.path / "subtitles.json"
    if attached.is_file():
        track = packages.read_json(attached)
        if not isinstance(track, dict) or track.get("schema") != SUBTITLE_SCHEMA or track.get("source") != "attached":
            raise ValueError("La pista adjunta de subtítulos es inválida.")
        return track
    reference = package.data.get("options", {}).get("subtitle") or {}
    if reference.get("reference_subtitles_sha256"):
        track = packages.read_json(package.path / "reference-cues.json")
        if (track.get("schema") != SUBTITLE_SCHEMA or track.get("source") != "reference_file"
                or track.get("sha256") != reference["reference_subtitles_sha256"]
                or packages.identity(track.get("cues")) != reference["reference_cues_sha256"]):
            raise ValueError("La pista de reproducción difiere de la referencia del paquete.")
        return track
    track = _published_track(package)
    if track is not None:
        return track
    if package.source:
        track = read_sidecar(package.source)
        if track is not None:
            return track
    return {"schema": SUBTITLE_SCHEMA, "source": "none", "name": None, "format": None,
            "offset_ms": 0, "cues": []}


def attach_subtitles(package: packages.Package, text: str, format: str,
                     offset_ms: int = 0, name: str | None = None) -> dict:
    kind = _format_name(format)
    if name is not None and not isinstance(name, str):
        raise ValueError("El nombre del subtítulo debe ser texto.")
    track = {
        "schema": SUBTITLE_SCHEMA, "source": "attached", "format": kind, "offset_ms": offset_ms,
        "name": Path(name.replace("\\", "/")).name if name else f"Subtítulos.{kind}",
        "cues": parse_cues(text, kind, offset_ms),
    }
    packages.write_json(package.path / "subtitles.json", track)
    return track
