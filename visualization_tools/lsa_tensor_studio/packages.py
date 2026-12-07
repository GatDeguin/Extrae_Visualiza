"""Versioned, immutable point packages with validated, replaceable derivations."""

from __future__ import annotations

import hashlib
import json
import re
import os
import tempfile
import zipfile
from pathlib import Path
from time import sleep

import numpy as np

from .tensor_topology import WORLD_SLOTS

SCHEMA = "lsa-studio-points/1"
VIDEO_LINK = "local-video.json"
VIDEO_LINK_SCHEMA = "slt-lsa-local-video-link/1"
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


def with_windows_sharing_retry(operation):
    if os.name == "nt":
        for delay in (.01, .02, .04, .08, .16):
            try:
                return operation()
            except PermissionError as error:
                if getattr(error, "winerror", None) not in {None, 5, 32, 33}:
                    raise
                sleep(delay)
    return operation()


def atomic_bytes(path: Path, write, *, replace=True) -> None:
    fd, name = tempfile.mkstemp(prefix=".pending-", dir=path.parent)
    temp = Path(name)
    try:
        with os.fdopen(fd, "wb") as file:
            write(file)
            file.flush()
            os.fsync(file.fileno())
        if replace:
            # A progress poll may briefly hold the destination without delete sharing on Windows.
            with_windows_sharing_retry(lambda: temp.replace(path))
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
    return json.loads(with_windows_sharing_retry(lambda: path.read_text(encoding="utf-8-sig")))


def read_npz(path: Path) -> dict[str, np.ndarray]:
    loaded = np.load(path, allow_pickle=False)
    if not isinstance(loaded, np.lib.npyio.NpzFile):
        raise ValueError("Se esperaba un archivo NPZ.")
    with loaded as archive:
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


def validate_points(arrays: dict[str, np.ndarray], count: int | None = None) -> None:
    if "timestamp_us" not in arrays or arrays["timestamp_us"].ndim != 1:
        raise ValueError("Forma inválida en timestamp_us.")
    actual = arrays["timestamp_us"].size
    if not actual:
        raise ValueError("No hay cuadros en el paquete.")
    if count is not None and actual != count:
        raise ValueError("El número de cuadros físicos difiere del índice del bloque.")
    channels = {
        "native_xyz": ((553, 3), "f"), "native_valid": ((553, 3), "b"),
        "point_usable": ((553,), "b"), "image_size": ((2,), "i"),
        "frame_index": ((), "i"), "timestamp_us": ((), "i"), "segment_id": ((), "i"),
        "time_valid": ((), "b"),
    }
    optional = {
        "pts": ((), "i"), "pts_valid": ((), "b"), "time_base_num": ((), "i"), "time_base_den": ((), "i"),
        "dense_between_known": ((), "b"), "dense_between_xy": ((553,), "b"),
        "dense_between_pose_anchor": ((33,), "b"), "dense_between_world": ((len(WORLD_SLOTS),), "b"),
    }
    channels.update({name: signature for name, signature in optional.items() if name in arrays})
    for name, (shape, kind) in channels.items():
        if name not in arrays or arrays[name].shape != (actual,) + shape or arrays[name].dtype.kind != kind:
            raise ValueError(f"Forma o tipo inválido en {name}.")
    for name, array in arrays.items():
        if array.shape[:1] != (actual,):
            raise ValueError(f"El número de cuadros difiere en {name}.")
        if name.endswith("_valid") and array.dtype != np.bool_:
            raise ValueError(f"Máscara inválida en {name}.")
    timestamps, indices = arrays["timestamp_us"], arrays["frame_index"]
    if np.any(timestamps[1:] <= timestamps[:-1]) or np.any(indices[1:] <= indices[:-1]):
        raise ValueError("El índice y reloj relativos deben avanzar dentro del paquete.")
    observed_pts = arrays.get("pts_valid")
    if observed_pts is not None and observed_pts.any():
        if "pts" not in arrays:
            raise ValueError("Falta el PTS marcado como observado.")
        for name in ("time_base_num", "time_base_den"):
            if name not in arrays or (arrays[name][observed_pts] <= 0).any():
                raise ValueError(f"Base racional inválida en {name}.")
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

    def publish(self, *, prepare=None, **details) -> Path:
        self.flush()
        if not self.manifest["frames"]:
            raise ValueError("La captura terminó sin cuadros.")
        self.manifest.update(details)
        self.manifest["coverage"] = dict(zip(("pose", "face", "hand_left", "hand_right"), map(int, self.coverage)))
        self.manifest["points_sha256"] = identity(self.manifest["chunks"])
        if prepare is not None:
            prepare(self.staging, self.manifest)
        write_json(self.staging / "manifest.json", self.manifest)
        try:
            self.staging.rename(self.target)
        except OSError:
            if not self.target.is_dir():
                raise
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
    def __init__(self, path: Path, *, verify: bool = False, tensor_digest: str | None = None):
        self.path = path
        if tensor_digest is not None and (not isinstance(tensor_digest, str) or not re.fullmatch(r"[0-9a-f]{64}", tensor_digest)):
            raise ValueError("La huella de la generación tensorial es inválida.")
        self.tensor_digest = tensor_digest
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
        previous_end = None
        for chunk in self.data["chunks"]:
            path = self.path / chunk["file"]
            if sha256(path) != chunk["sha256"]:
                raise ValueError(f"Bloque de puntos alterado: {chunk['file']}.")
            try:
                block = read_npz(path)
                validate_points(block, count=chunk["end"] - chunk["start"])
            except (ValueError, EOFError, zipfile.BadZipFile) as error:
                raise ValueError(f"Bloque de puntos inválido: {chunk['file']}. {error}") from error
            indices, timestamps = block["frame_index"], block["timestamp_us"]
            if previous_end is not None and (indices[0] <= previous_end[0] or timestamps[0] <= previous_end[1]):
                raise ValueError(f"El índice y reloj retroceden entre bloques: {chunk['file']}.")
            previous_end = indices[-1], timestamps[-1]

    @property
    def original_source(self) -> Path | None:
        value = self.data["source"].get("path")
        return Path(value) if value else None

    @property
    def source(self) -> Path | None:
        link_path = self.path / VIDEO_LINK
        if not link_path.is_file() or self.data["source"].get("type") != "video":
            return self.original_source
        try:
            link = read_json(link_path)
            if (isinstance(link, dict) and link.get("schema") == VIDEO_LINK_SCHEMA
                    and link.get("package_id") == self.data["id"]
                    and link.get("points_sha256") == self.data["points_sha256"]
                    and link.get("source_sha256") == self.data["source"].get("sha256")
                    and isinstance(link.get("path"), str) and (video := Path(link["path"])).is_absolute()):
                return video
        except (OSError, ValueError):
            pass
        return self.original_source

    def link_video(self, path: Path) -> dict:
        source = self.data["source"]
        expected = source.get("sha256")
        if source.get("type") != "video" or not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
            raise ValueError("El paquete necesita una huella de video original.")
        video = path.expanduser().resolve(strict=True)
        if not video.is_file():
            raise ValueError("Elegí un archivo de video para vincular al paquete.")
        if sha256(video) != expected:
            raise ValueError("El video elegido difiere de la huella del original.")
        self.verify()
        link = {"schema": VIDEO_LINK_SCHEMA, "package_id": self.data["id"], "points_sha256": self.data["points_sha256"],
                "source_sha256": expected, "path": str(video)}
        write_json(self.path / VIDEO_LINK, link)
        return link

    def card(self) -> dict:
        width, height = self.data["image_size"]
        source = self.source
        return {
            "id": self.data["id"], "name": self.data["name"], "frames": self.data["frames"],
            "width": width, "height": height, "has_video": bool(source and source.is_file()),
            "has_tensors": self.has_tensors,
            "has_dataset": (self.path / "dataset.jsonl").is_file(), "coverage": self.data["coverage"],
            "clock_source": self.data.get("clock_sources", []), "source": self.data["source"],
            "capabilities": self.data.get("capabilities", {}),
        }

    @property
    def has_tensors(self) -> bool:
        return self.tensor_digest is not None or (self.path / "derived.json").is_file()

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
        if self.tensor_digest is not None:
            return self.select_derived(verify=verify)[0]
        manifest = read_json(self.path / "derived.json")
        return self._check_derived(manifest, verify)

    def select_derived(self, *, digest=None, spaces_digest=None, verify: bool = True,
                       archived_only: bool = False) -> tuple[dict, str]:
        """Resolve an exact sealed generation even after the viewer regenerates tensors."""
        if self.tensor_digest is not None and digest not in (None, self.tensor_digest):
            raise ValueError("La huella solicitada difiere de la generación fijada para el paquete.")
        digest = self.tensor_digest if digest is None else digest
        active = self.path / "derived.json"
        candidates = sorted(self.path.glob("tensor-*/index.json"))
        if archived_only:
            if digest is None:
                raise ValueError("Indicá la huella exacta de la generación archivada.")
        else:
            candidates.insert(0, active)
        for candidate in candidates:
            if not candidate.is_file() or (archived_only and candidate.resolve(strict=True) != candidate.absolute()):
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
            return self._check_derived(manifest, verify), checksum
        raise ValueError("El índice de tensores alterado o los espacios requeridos no están disponibles.")

    def archived_tensor_digests(self, *, spaces_digest: str | None = None) -> list[str]:
        result = []
        for candidate in sorted(self.path.glob("tensor-*/index.json")):
            try:
                if candidate.resolve(strict=True) != candidate.absolute():
                    continue
                payload = candidate.read_bytes()
                manifest = json.loads(payload)
                if manifest["directory"] != candidate.parent.name:
                    continue
                if spaces_digest is not None and manifest["spaces_sha256"] != spaces_digest:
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
