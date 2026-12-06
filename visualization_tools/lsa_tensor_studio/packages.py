"""Versioned, immutable point packages with validated, replaceable derivations."""

from __future__ import annotations

import hashlib
import json
import re
import os
import tempfile
import zipfile
from pathlib import Path

import numpy as np

from .tensor_topology import WORLD_SLOTS

SCHEMA = "lsa-studio-points/1"
CHUNK_FRAMES = 256
ID_PATTERN = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}\Z")


def sha256(path: Path) -> str:
    with path.open("rb") as file:
        digest = hashlib.sha256()
        for block in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def canonical(data) -> bytes:
    return json.dumps(data, ensure_ascii=False, sort_keys=True, allow_nan=False,
                      separators=(",", ":")).encode("utf-8")


def identity(data) -> str:
    return hashlib.sha256(canonical(data)).hexdigest()


def atomic_bytes(path: Path, write, *, replace=True) -> None:
    fd, name = tempfile.mkstemp(prefix=".pending-", dir=path.parent)
    temp = Path(name)
    try:
        with os.fdopen(fd, "wb") as file:
            write(file)
            file.flush()
            os.fsync(file.fileno())
        if replace:
            temp.replace(path)
        elif os.name == "nt":
            temp.rename(path)  # Windows rename fails when the destination exists.
        else:
            os.link(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def write_json(path: Path, data, *, replace=True) -> None:
    atomic_bytes(path, lambda file: file.write(canonical(data) + b"\n"), replace=replace)


def write_npz(path: Path, arrays: dict[str, np.ndarray]) -> str:
    atomic_bytes(path, lambda file: np.savez_compressed(file, **arrays))
    return sha256(path)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_npz(path: Path) -> dict[str, np.ndarray]:
    with np.load(path, allow_pickle=False) as archive:
        return {name: archive[name] for name in archive.files}


def asset_name(name: str) -> str:
    if not isinstance(name, str) or not ID_PATTERN.fullmatch(name) or name in {".", ".."}:
        raise ValueError("Identificador de paquete o archivo inválido.")
    return name


def package_id(name: str, fingerprint: str) -> str:
    stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", Path(name).stem).strip("_-")[:58] or "captura"
    return f"{stem}-{fingerprint[:16]}"


def stack_rows(rows: list[dict]) -> dict[str, np.ndarray]:
    keys = rows[0].keys()
    if any(row.keys() != keys for row in rows):
        raise ValueError("La forma del registro cambió dentro de un mismo perfil.")
    return {name: np.stack([row[name] for row in rows]) for name in keys}


def validate_points(arrays: dict[str, np.ndarray]) -> None:
    count = len(arrays["timestamp_us"])
    if not count:
        raise ValueError("No hay cuadros en el paquete.")
    shapes = {
        "native_xyz": (count, 553, 3), "native_valid": (count, 553, 3),
        "point_usable": (count, 553), "image_size": (count, 2),
        "frame_index": (count,), "timestamp_us": (count,), "segment_id": (count,),
        "time_valid": (count,),
    }
    for name, shape in shapes.items():
        if arrays[name].shape != shape:
            raise ValueError(f"Forma inválida en {name}.")
    for name, shape in (("dense_between_known", (count,)), ("dense_between_xy", (count, 553)),
                        ("dense_between_pose_anchor", (count, 33)),
                        ("dense_between_world", (count, len(WORLD_SLOTS)))):
        if name in arrays and (arrays[name].shape != shape or arrays[name].dtype != np.bool_):
            raise ValueError(f"Máscara de continuidad inválida en {name}.")
    if np.any(np.diff(arrays["timestamp_us"]) <= 0) or np.any(np.diff(arrays["frame_index"]) <= 0):
        raise ValueError("El índice y reloj relativos deben avanzar dentro del paquete.")
    if np.any(arrays["image_size"] <= 0) or not np.isfinite(arrays["native_xyz"]).all():
        raise ValueError("Coordenadas o dimensiones inválidas.")
    if np.any(arrays["native_xyz"][~arrays["native_valid"]] != 0):
        raise ValueError("Las coordenadas sin valor nativo deben usar relleno cero.")
    if np.any(arrays["point_usable"] & ~arrays["native_valid"][:, :, :2].all(axis=2)):
        raise ValueError("Un punto usable necesita soporte XY nativo.")


class PointWriter:
    def __init__(self, root: Path, item_id: str, name: str, source: dict, options: dict):
        self.root = root
        self.id = asset_name(item_id)
        root.mkdir(parents=True, exist_ok=True)
        self.target = root / item_id
        self.staging = Path(tempfile.mkdtemp(prefix=".capture-", dir=root))
        self.manifest = {
            "schema": SCHEMA, "id": item_id, "name": name, "source": source, "options": options,
            "frames": 0, "chunks": [], "coverage": {},
        }
        self.pending: list[dict] = []
        self.coverage = np.zeros(4, dtype=np.int64)
        self.previous: tuple[int, int] | None = None

    def append(self, row: dict) -> None:
        stamp = int(row["frame_index"]), int(row["timestamp_us"])
        if self.previous is not None and any(a >= b for a, b in zip(self.previous, stamp)):
            raise ValueError("Retroceso de índice o reloj durante la escritura.")
        self.previous = stamp
        self.pending.append(row)
        point_usable = row["point_usable"]
        for index, (start, stop) in enumerate(((0, 33), (33, 511), (511, 532), (532, 553))):
            self.coverage[index] += bool(np.any(point_usable[start:stop]))
        if len(self.pending) == CHUNK_FRAMES:
            self.flush()

    def flush(self) -> None:
        if not self.pending:
            return
        arrays = stack_rows(self.pending)
        validate_points(arrays)
        begin = self.manifest["frames"]
        stop = begin + len(self.pending)
        name = "keypoints.npz" if begin == 0 else f"keypoints-{begin:09d}.npz"
        checksum = write_npz(self.staging / name, arrays)
        self.manifest["chunks"].append({"file": name, "sha256": checksum, "start": begin, "end": stop})
        self.manifest["frames"] = stop
        self.manifest["image_size"] = arrays["image_size"][0].tolist()
        self.pending.clear()

    def publish(self, **details) -> Path:
        self.flush()
        if not self.manifest["frames"]:
            raise ValueError("La captura terminó sin cuadros.")
        self.manifest.update(details)
        self.manifest["coverage"] = dict(zip(("pose", "face", "hand_left", "hand_right"), map(int, self.coverage)))
        self.manifest["points_sha256"] = identity(self.manifest["chunks"])
        write_json(self.staging / "manifest.json", self.manifest)
        try:
            self.staging.rename(self.target)
        except OSError:
            existing = Package(self.target, verify=True)
            if existing.data["points_sha256"] != self.manifest["points_sha256"]:
                raise ValueError("Ya existe una extracción diferente para esa identidad.")
            self.discard()
        return self.target

    def discard(self) -> None:
        if self.staging.is_dir():
            for file in self.staging.iterdir():
                file.unlink()
            self.staging.rmdir()


class Package:
    def __init__(self, path: Path, *, verify: bool = False):
        self.path = path
        self.data = read_json(path / "manifest.json")
        if self.data["schema"] != SCHEMA or self.data["id"] != path.name:
            raise ValueError("Manifiesto de paquete inválido.")
        if not self.data["chunks"] or identity(self.data["chunks"]) != self.data["points_sha256"]:
            raise ValueError("El índice de puntos no coincide con su huella.")
        self.validate_chunks(self.data)
        if verify:
            self.verify()

    @staticmethod
    def validate_chunks(manifest):
        expected = 0
        for chunk in manifest["chunks"]:
            asset_name(chunk["file"])
            if chunk["start"] != expected or chunk["end"] <= expected:
                raise ValueError("Índice discontinuo de bloques.")
            expected = chunk["end"]
        if expected != manifest["frames"]:
            raise ValueError("El número de cuadros difiere del índice.")

    def verify(self) -> None:
        for chunk in self.data["chunks"]:
            if sha256(self.path / chunk["file"]) != chunk["sha256"]:
                raise ValueError(f"Bloque de puntos alterado: {chunk['file']}.")

    @property
    def source(self) -> Path | None:
        value = self.data["source"].get("path")
        return Path(value) if value else None

    def card(self) -> dict:
        width, height = self.data["image_size"]
        return {
            "id": self.data["id"], "name": self.data["name"], "frames": self.data["frames"],
            "width": width, "height": height, "has_video": bool(self.source and self.source.is_file()),
            "has_tensors": (self.path / "derived.json").is_file(),
            "has_dataset": (self.path / "dataset.jsonl").is_file(), "coverage": self.data["coverage"],
            "clock_source": self.data.get("clock_sources", []), "source": self.data["source"],
            "capabilities": self.data.get("capabilities", {}),
        }

    def chunks(self):
        for chunk in self.data["chunks"]:
            yield chunk, read_npz(self.path / chunk["file"])

    def dataset_row(self) -> dict | None:
        path = self.path / "dataset.jsonl"
        if not path.is_file():
            return None
        with path.open(encoding="utf-8-sig") as handle:
            rows = [json.loads(line) for line in handle if line.strip()]
        matches = [row for row in rows if isinstance(row, dict) and row.get("package_id") == self.data["id"]]
        if len(matches) > 1:
            raise ValueError("Hay más de una referencia para este paquete.")
        if not matches:
            return None
        row = matches[0]
        if row.get("points_sha256") not in (None, self.data["points_sha256"]):
            raise ValueError("La referencia corresponde a otro registro de puntos.")
        return row

    def derived(self, verify: bool = False) -> dict:
        manifest = read_json(self.path / "derived.json")
        return self._check_derived(manifest, verify)

    def select_derived(self, *, digest=None, spaces_digest=None) -> tuple[dict, str]:
        """Resolve an exact sealed generation even after the viewer regenerates tensors."""
        active = self.path / "derived.json"
        candidates = [active, *sorted(self.path.glob("tensor-*/index.json"))]
        for candidate in candidates:
            if not candidate.is_file():
                continue
            payload = candidate.read_bytes()
            checksum = hashlib.sha256(payload).hexdigest()
            if digest is not None and checksum != digest:
                continue
            manifest = json.loads(payload)
            if spaces_digest is not None and manifest["spaces_sha256"] != spaces_digest:
                continue
            if candidate != active and manifest["directory"] != candidate.parent.name:
                raise ValueError("El índice archivado declara otra carpeta tensorial.")
            return self._check_derived(manifest, True), checksum
        raise ValueError("El índice de tensores alterado o los espacios requeridos no están disponibles.")

    def archived_tensor_digests(self) -> list[str]:
        result = []
        for candidate in sorted(self.path.glob("tensor-*/index.json")):
            try:
                payload = candidate.read_bytes()
                manifest = json.loads(payload)
                if manifest["directory"] != candidate.parent.name:
                    continue
                self._check_derived(manifest, False)
            except (OSError, ValueError, KeyError, TypeError):
                continue
            result.append(hashlib.sha256(payload).hexdigest())
        return result

    def _check_derived(self, manifest: dict, verify: bool) -> dict:
        self.validate_chunks(manifest)
        if (manifest["schema"] != "lsa-studio-tensors/1" or manifest["frames"] != self.data["frames"]
                or manifest["points_sha256"] != self.data["points_sha256"]):
            raise ValueError("Los tensores corresponden a otro paquete de puntos.")
        asset_name(manifest["directory"])
        directory = self.path / manifest["directory"]
        if verify:
            if sha256(directory / "spaces.json") != manifest["spaces_sha256"]:
                raise ValueError("El esquema de tensor cambió.")
            for chunk in manifest["chunks"]:
                if sha256(directory / chunk["file"]) != chunk["sha256"]:
                    raise ValueError(f"Bloque tensorial alterado: {chunk['file']}.")
        return manifest

    def download(self, file: str, output) -> None:
        if file == "manifest":
            output.write((self.path / "manifest.json").read_bytes())
            return
        if file == "dataset":
            output.write((self.path / "dataset.jsonl").read_bytes())
            return
        manifest = self.data if file == "points" else self.derived(verify=True)
        directory = self.path if file == "points" else self.path / manifest["directory"]
        if file == "spaces":
            output.write((directory / "spaces.json").read_bytes())
        else:
            self.verify()
            with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
                index = "manifest.json" if file == "points" else "derived.json"
                archive.writestr(index, canonical(manifest) + b"\n")
                if file == "tensors":
                    archive.write(directory / "spaces.json", arcname="spaces.json")
                for chunk in manifest["chunks"]:
                    archive.write(directory / chunk["file"], arcname=chunk["file"])
