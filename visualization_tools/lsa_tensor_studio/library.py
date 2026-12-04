"""Dataset descriptors for the saved packages served by the local viewer."""

from __future__ import annotations

from functools import lru_cache
import json
import logging
from pathlib import Path
import re

from . import packages


LOG = logging.getLogger(__name__)
FIELDS = ("corpus", "split", "official_split", "local_role", "participant", "repetition",
          "task", "text", "class_id", "clip_id", "recording", "reference_id")
LSA64_ID = re.compile(r"([0-9]{3})_([0-9]{3})_([0-9]{3})")


def file_version(path):
    try:
        stat = path.stat()
    except FileNotFoundError:
        return None
    return stat.st_mtime_ns, stat.st_size


def version(root):
    return f"{root.stat().st_mtime_ns}/{file_version(root / 'library.jsonl')}"


@lru_cache(maxsize=4)
def _index(path, version):
    if version is None:
        return {}
    result = {}
    with path.open(encoding="utf-8-sig") as handle:
        for line in handle:
            if line.strip():
                row = json.loads(line)
                identifier = packages.asset_name(row["package_id"])
                if identifier in result:
                    raise ValueError("La biblioteca repite un identificador de paquete.")
                result[identifier] = row
    return result


def index(root):
    path = root / "library.jsonl"
    return _index(path, file_version(path))


def is_isolated(row):
    return (row.get("task") == "isolated_sign" or row.get("target_unit") in ("isolated_sign", "isolated_sign_class")
            or row.get("corpus") == "LSA64" or row.get("dataset") == "lsa64"
            or row.get("provenance") == "repos_train_video_manifest"
            and LSA64_ID.fullmatch(str(row.get("clip_id", ""))) is not None)


def descriptor(package, indexed=None):
    row = package.dataset_row() or {}
    if indexed:
        expected = indexed.get("points_sha256")
        if expected is not None and expected != package.data["points_sha256"]:
            raise ValueError("La referencia de biblioteca corresponde a otros puntos.")
        video = indexed.get("source_video_sha256")
        if video is not None and video != package.data["source"].get("sha256"):
            raise ValueError("La referencia de biblioteca corresponde a otro video.")
        if row.get("clip_id") and indexed.get("clip_id") and row["clip_id"] != indexed["clip_id"]:
            raise ValueError("El identificador del clip difiere entre la biblioteca y el paquete.")
        if row.get("text") and indexed.get("text") and row["text"] != indexed["text"]:
            raise ValueError("El texto de la referencia difiere entre la biblioteca y el paquete.")
        row = {**row, **indexed}
    # Only public corpus fields belong in the browser. The source/receipt paths
    # in both manifests stay on the host.
    result = {key: row[key] for key in FIELDS if type(row.get(key)) in (str, int)}
    if indexed and indexed.get("split"):
        result.setdefault("official_split", indexed["split"])
    if is_isolated(row):
        result.update(corpus="LSA64", task="isolated_sign")
        if isinstance(row.get("label"), str) and row["label"]:
            result["text"] = row["label"]
        if type(row.get("signer")) in (int, str):
            result.setdefault("participant", row["signer"])
        parts = LSA64_ID.fullmatch(str(row.get("clip_id", "")))
        if parts:
            for key, value in zip(("class_id", "participant", "repetition"), parts.groups()):
                result.setdefault(key, value)
        if row.get("provenance") in ("repos_train_video_manifest", "repos_train_class_label") and row.get("split"):
            result.setdefault("official_split", row["split"])
    elif (row.get("corpus") == "LSA-T" or row.get("dataset") == "lsat"
          or row.get("provenance") == "published_subtitle_technical_review_only"):
        result.update(corpus="LSA-T", task="translation")
        if row.get("track"):
            result.setdefault("participant", row["track"])
    return result


def cards(root: Path):
    indexed = index(root)
    result = []
    for path in sorted(root.iterdir(), key=lambda p: p.name):
        if path.name.startswith(".") or not (path / "manifest.json").is_file():
            continue
        try:
            package = packages.Package(path)
            card = package.card()
            summary = {key: card[key] for key in ("id", "frames", "has_tensors", "has_video")}
            summary["name"] = Path(str(card["name"]).replace("\\", "/")).name
            summary["library"] = descriptor(package, indexed.get(path.name))
            result.append(summary)
        except (OSError, ValueError, KeyError) as error:
            LOG.warning("Paquete omitido %s: %s", path.name, error)
    return result
