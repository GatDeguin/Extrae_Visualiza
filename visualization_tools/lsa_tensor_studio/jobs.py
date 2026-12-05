"""Extraction, conversion, and resumable batch entry points."""

from __future__ import annotations

import contextlib
import hashlib
import importlib.metadata
import logging
import shutil
import tempfile
import threading
import time
import uuid
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import packages as store
from .isolation import run_capture

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUTPUT = ROOT / "data" / "lsa_tensor_studio"
DEFAULT_MODEL = ROOT / "safari_prototype" / "site" / "vendor" / "mediapipe" / "holistic_landmarker.task"
VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".webm", ".mts", ".mpg", ".wmv"}
KP79_FACE = (61, 0, 291, 17, 78, 13, 308, 14, 82, 312,
             70, 63, 105, 66, 336, 296, 334, 293, 33, 133, 362, 263, 1, 2, 98, 327)
KP79_POSE = (11, 12, 13, 14, 15, 16, 0, 2, 5, 7, 8)
KP79 = np.asarray((*range(511, 553), *(33 + n for n in KP79_FACE), *KP79_POSE))
H553_EXTRA = np.asarray((*(33 + n for n in range(478) if n not in KP79_FACE),
                         *(n for n in range(33) if n not in KP79_POSE)))
LOG = logging.getLogger(__name__)


def capture_recipe(profile: str, model: Path) -> dict:
    return {
        "profile": profile, "model_sha256": store.sha256(model) if profile == "tasks" else None,
        "mediapipe": importlib.metadata.version("mediapipe"),
        "capture_sha256": store.sha256(Path(__file__).with_name("capture.py")),
        "hand_surface_sha256": store.sha256(Path(__file__).with_name("hand_appearance.py")),
    }


def file_path(value: str | Path, base: Path = ROOT) -> Path:
    path = Path(value).expanduser()
    path = (base / path).resolve(strict=True)
    if not path.is_file():
        raise ValueError(f"El origen debe ser un archivo: {path.name}.")
    return path


def roi_tuple(value) -> tuple | None:
    if value is None:
        return None
    if not isinstance(value, (list, tuple)) or len(value) != 4 or any(type(x) is not int for x in value):
        raise ValueError("El ROI necesita cuatro coordenadas enteras X0, Y0, X1, Y1.")
    x0, y0, x1, y1 = value
    if min(x0, y0) < 0 or x1 <= x0 or y1 <= y0:
        raise ValueError("El ROI no tiene un área positiva en la imagen.")
    return tuple(value)


def receipt_for(path, expected_video: str) -> dict:
    receipt = store.read_json(file_path(path))
    video_hash = receipt.get("source_video_sha256", receipt.get("clip_sha256"))
    if video_hash != expected_video:
        raise ValueError("La huella del video difiere de la del recibo.")
    return receipt


@dataclass(frozen=True)
class VideoInput:
    path: Path
    name: str
    digest: str
    roi: tuple | None
    identity: dict
    subtitle: dict | None
    stride: int
    verified_frames: frozenset[int] | None = None
    reference_track: dict | None = None


def video_input(entry: dict, base: Path = ROOT) -> VideoInput:
    path = file_path(entry["path"], base)
    digest = store.sha256(path)
    if entry.get("sha256") and entry["sha256"].casefold() != digest:
        raise ValueError("La huella del archivo no coincide con el manifiesto.")
    roi = roi_tuple(entry.get("roi"))
    identity = {"status": "roi_usuario" if roi else "seleccion_automatica_por_encuadre"}
    subtitle = None
    if entry.get("track_receipt"):
        receipt_path = file_path(entry["track_receipt"], base)
        receipt = receipt_for(receipt_path, digest)
        certified_roi = roi_tuple(receipt.get("roi_pixels"))
        if roi is not None and roi != certified_roi:
            raise ValueError("El ROI difiere de la pista acreditada en el recibo.")
        roi = certified_roi
        review = receipt.get("review") or {}
        identity = {
            "status": "roi_de_recibo", "track": receipt.get("selected_signer"),
            "receipt_sha256": store.sha256(receipt_path), "recording": review.get("source_recording"),
            "scope": "El recibo acredita el recorte histórico en su muestreo.",
        }
        if review.get("reference"):
            subtitle = {"text": review["reference"], "provenance": review.get("reference_source"),
                        "clip_id": review.get("id"), "recording": review.get("source_recording"),
                        "split": receipt.get("split"), "published_spans": review.get("published_spans")}
    text = entry.get("subtitle")
    track = None
    if entry.get("reference_subtitles"):
        from .subtitles import parse_cues, SUBTITLE_SCHEMA
        file = file_path(entry["reference_subtitles"], base)
        raw = file.read_bytes()
        kind = file.suffix.lower().lstrip(".")
        cues = parse_cues(raw.decode("utf-8-sig"), kind)
        if not cues:
            raise ValueError("El archivo de referencia está vacío.")
        joined = " ".join(" ".join(cue["text"].split()) for cue in cues)
        if text is not None and text != joined:
            raise ValueError("El texto escrito difiere del archivo de subtítulos elegido.")
        text = joined
        track = dict(schema=SUBTITLE_SCHEMA, source="reference_file", format=kind, name=file.name,
                     offset_ms=0, cues=cues, sha256=hashlib.sha256(raw).hexdigest())
    if text is not None:
        if not isinstance(text, str) or not text.strip():
            raise ValueError("El subtítulo debe ser texto con contenido.")
        if subtitle and text != subtitle["text"]:
            raise ValueError("El texto difiere del subtítulo del recibo.")
        subtitle = subtitle or {"text": text, "provenance": "subtitulos_usuario" if track else "manifiesto_usuario", "clip_id": entry.get("clip_id"),
                               "recording": entry.get("recording"), "split": entry.get("split"),
                               "published_spans": entry.get("published_spans")}
        if track:
            subtitle["reference_subtitles_sha256"] = track["sha256"]
            subtitle["reference_cues_sha256"] = store.identity(track["cues"])
    if subtitle and entry.get("split") and (entry["split"] not in {"train", "dev", "test"} or entry["split"] != subtitle["split"]):
        raise ValueError("La partición indicada es inválida o difiere del recibo.")
    if subtitle and entry.get("recording") and entry["recording"] != subtitle["recording"]:
        raise ValueError("La grabación indicada difiere del recibo.")
    stride = entry.get("stride", 1)
    if type(stride) is not int or not 1 <= stride <= 300:
        raise ValueError("El paso de muestreo debe ser un entero de 1 a 300.")
    return VideoInput(path, entry.get("name") or path.name, digest, roi, identity, subtitle, stride, reference_track=track)


def clock_row(frame, segment: int) -> dict:
    pts_available = frame.pts is not None and frame.time_base_num is not None and frame.time_base_den is not None
    return {
        "timestamp_us": np.int64(frame.timestamp_us), "frame_index": np.int64(frame.index),
        "segment_id": np.int32(segment), "pts": np.int64(frame.pts if pts_available else 0),
        "pts_valid": np.bool_(pts_available), "time_valid": np.bool_(frame.time_valid),
        "time_base_num": np.int64(frame.time_base_num if pts_available else 0),
        "time_base_den": np.int64(frame.time_base_den if pts_available else 0),
        "sample_aspect_num": np.int32(getattr(frame, "sample_aspect_ratio_num", None) or 1),
        "sample_aspect_den": np.int32(getattr(frame, "sample_aspect_ratio_den", None) or 1),
        "capture_monotonic_ns": np.int64(getattr(frame, "capture_monotonic_ns", None) or 0),
    }


def write_dataset(path: Path, manifest: dict, subtitle: dict | None) -> None:
    if not subtitle:
        return
    row = {
        **subtitle, "schema": "lsa-studio-pair/1", "package_id": manifest["id"],
        "source_video_sha256": manifest["source"].get("sha256"),
        "track": manifest["source"]["identity"].get("track"),
        "points_sha256": manifest["points_sha256"], "tensors_index": "derived.json",
        "target_unit": "isolated_sign_class" if subtitle.get("task") == "isolated_sign" else "complete_video_published_text",
        "word_sign_alignment": None,
    }
    store.atomic_bytes(path / "dataset.jsonl", lambda file: file.write(store.canonical(row) + b"\n"))


def _extract(writer, stream, model, profile, roi, stride, stop, progress, live, camera, subtitle=None,
             verified_frames=None):
    from .capture import Landmarker

    clocks = Counter()
    timings = []
    timing_highwater = 2048
    started = time.perf_counter()
    count = 0
    segment = 0
    previous = None
    with contextlib.closing(stream), Landmarker(model, profile=profile) as tracker:
        for frame in stream:
            if stop.is_set():
                break
            if frame.index % stride or (verified_frames is not None and frame.index not in verified_frames):
                continue
            before = time.perf_counter()
            row = tracker.detect(frame, roi)
            # Drop derived continuity across decoder disruptions and loss of every region.
            seen = bool(np.any(row["point_usable"]))
            frame_segment = frame.segment_id
            if previous and (previous[0] != frame_segment or previous[1] != seen
                             or previous[2] + stride != frame.index):
                segment += 1
            previous = (frame_segment, seen, frame.index)
            row.update(clock_row(frame, segment))
            writer.append(row)
            elapsed = time.perf_counter() - before
            if len(timings) >= timing_highwater:
                timings = timings[::2]
            timings.append(elapsed)
            count += 1
            clocks[getattr(frame, "clock_source", "no_documentado")] += 1
            if live is not None:
                live(frame, row, count - 1)
            if count == 1 or count % 8 == 0:
                progress(count)
        capabilities = tracker.capabilities
    if stop.is_set() and not camera:
        return None
    if verified_frames is not None and count != len(verified_frames):
        raise ValueError("El video decodificado no contiene todos los cuadros de identidad seleccionados.")
    if not count:
        if stop.is_set():
            return None
        raise ValueError("No se obtuvieron cuadros de la fuente.")
    duration = max(time.perf_counter() - started, 1e-6)
    path = writer.publish(
        completed=True, capabilities=capabilities, clock_sources=dict(clocks),
        performance={"duration_s": duration, "frames_per_s": count / duration,
                     "detector_and_write_p50_ms": float(np.percentile(timings, 50) * 1000),
                     "detector_and_write_p95_ms": float(np.percentile(timings, 95) * 1000)},
    )
    progress(count)
    write_dataset(path, writer.manifest, subtitle)
    return path


def extract_video(item: VideoInput, root=DEFAULT_OUTPUT, model=DEFAULT_MODEL, profile="tasks",
                  stop=None, progress=lambda count: None, live=None) -> tuple[Path | None, bool]:
    from .capture import video_frames

    source = {"type": "video", "path": str(item.path), "sha256": item.digest, "identity": item.identity}
    options = {**capture_recipe(profile, model), "roi": item.roi, "stride": item.stride, "subtitle": item.subtitle}
    identifier = store.package_id(item.name, store.identity([item.digest, item.identity, options, store.SCHEMA]))
    destination = root / identifier
    if destination.exists():
        package = store.Package(destination, verify=True)
        write_dataset(destination, package.data, item.subtitle)
        if item.reference_track:
            store.write_json(destination / "reference-cues.json", item.reference_track)
        return destination, True
    writer = store.PointWriter(root, identifier, item.name, source, options)
    try:
        if item.reference_track:
            store.write_json(writer.staging / "reference-cues.json", item.reference_track)
        stream = video_frames(item.path)
        path = _extract(writer, stream, model, profile, item.roi, item.stride,
                        stop or threading.Event(), progress, live, False, item.subtitle, item.verified_frames)
        return path, False
    finally:
        writer.discard()


def extract_camera(index: int, root: Path, model: Path, profile: str, stop, progress, live, roi=None) -> Path | None:
    from .capture import camera_frames

    session = uuid.uuid4().hex
    name = f"Webcam {index}"
    source = {"type": "camera", "session": session, "camera": index,
              "identity": {"status": "roi_usuario" if roi else "seleccion_automatica_por_encuadre"}}
    options = {**capture_recipe(profile, model), "roi": roi, "stride": 1}
    writer = store.PointWriter(root, store.package_id(name, session), name, source, options)
    try:
        return _extract(writer, camera_frames(index, stop), model, profile, roi, 1, stop,
                        progress, live, True)
    finally:
        writer.discard()


def convert_package(path: Path, *, progress=lambda count: None, stop=None) -> dict:
    from . import tensors

    package = store.Package(path, verify=True)
    source = Path(tensors.__file__)
    dependencies = (source, source.with_name("tensor_topology.py"), source.with_name("mediapipe_edges.json"))
    recipe = store.identity({"converter": {p.name: store.sha256(p) for p in dependencies if p.is_file()},
                             "points": package.data["points_sha256"]})
    name = f"tensor-{recipe[:20]}"
    destination = path / name
    descriptor_path = path / "derived.json"
    if descriptor_path.exists():
        old = package.derived(verify=True)
        if old["directory"] == name:
            return old
    stage = Path(tempfile.mkdtemp(prefix=".tensor-", dir=path))
    chunks = []
    history = None
    first_spaces = None
    try:
        for block, points in package.chunks():
            if stop is not None and stop.is_set():
                raise InterruptedError("Conversión pausada.")
            if history is None:
                prefix = 0
                combined = points
            else:
                prefix = len(history["timestamp_us"])
                combined = {key: np.concatenate((history[key], value)) for key, value in points.items()}
            arrays, spaces = tensors.convert({
                **combined, "frame_step": np.int64(package.data["options"].get("stride", 1)),
            })
            if first_spaces is None:
                spaces["kp79"] = {"slots": KP79.tolist(), "xy_units": "source_pixels",
                                   "confidence": "native_score_when_usable"}
                first_spaces = spaces
            temporal = set(spaces.get("temporal_arrays", arrays))
            arrays = {key: (value[prefix:] if key in temporal else value) for key, value in arrays.items()}
            xy = points["native_xyz"][:, KP79, :2] * points["image_size"][:, None, :]
            usable = points["point_usable"][:, KP79]
            arrays["kp79_xy"] = np.where(usable[:, :, None], xy, 0).astype(np.float32)
            arrays["kp79_valid"] = usable
            scores = points.get("scores", np.zeros_like(points["point_usable"], dtype=np.float32))
            score_valid = points.get("score_valid", np.zeros_like(points["point_usable"]))
            arrays["kp79_scores"] = np.where(usable & score_valid[:, KP79], scores[:, KP79], 0)
            filename = "tensors.npz" if not chunks else f"tensors-{block['start']:09d}.npz"
            checksum = store.write_npz(stage / filename, arrays)
            chunks.append({"file": filename, "sha256": checksum, "start": block["start"], "end": block["end"]})
            times = combined["timestamp_us"]
            left = max(0, int(np.searchsorted(times, times[-1] - 800_000)) - 2)
            history = {key: value[left:].copy() for key, value in combined.items()}
            progress(block["end"])
        first_spaces["temporal_arrays"] = sorted(set(first_spaces.get("temporal_arrays", arrays))
                                                | {"kp79_xy", "kp79_valid", "kp79_scores"})
        names = package.data.get("capabilities", {}).get("face_blendshape_names")
        if names and "face_extras" in first_spaces:
            first_spaces["face_extras"]["face_blendshapes"]["names"] = names
        store.write_json(stage / "spaces.json", first_spaces)
        descriptor = {
            "schema": "lsa-studio-tensors/1", "directory": name, "frames": package.data["frames"],
            "points_sha256": package.data["points_sha256"], "spaces_sha256": store.sha256(stage / "spaces.json"),
            "chunks": chunks, "recipe_sha256": recipe,
        }
        store.write_json(stage / "index.json", descriptor)
        if not destination.exists():
            try:
                stage.rename(destination)
            except OSError:
                if not destination.is_dir():
                    raise
        # A concurrently published derivation wins only when its index and assets verify.
        persisted = store.read_json(destination / "index.json")
        for asset in persisted["chunks"]:
            if store.sha256(destination / asset["file"]) != asset["sha256"]:
                raise ValueError("Archivo convertido incompleto.")
        if store.sha256(destination / "spaces.json") != persisted["spaces_sha256"]:
            raise ValueError("Esquema convertido incompleto.")
        store.write_json(descriptor_path, persisted)
        return persisted
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def import_h553(kp79_path, dense_path, receipt_path, video_path, root=DEFAULT_OUTPUT, fps=None) -> Path:
    from .capture import video_frames

    kp79_path, dense_path, receipt_path = map(file_path, (kp79_path, dense_path, receipt_path))
    receipt = store.read_json(receipt_path)
    hashes = [store.sha256(p) for p in (kp79_path, dense_path)]
    if hashes != [receipt.get("kp79_sha256"), receipt.get("dense_sha256")]:
        raise ValueError("Los NPZ históricos no coinciden con el recibo H553.")
    compact, extra = map(store.read_npz, (kp79_path, dense_path))
    indices = compact["frame_index"]
    verified = compact["signer_verified"]
    if not np.array_equal(indices, extra["frame_index"]) or not np.array_equal(verified, extra["signer_verified"]):
        raise ValueError("Los relojes o máscaras de identidad históricos difieren.")
    if str(compact["coordinate_units"].item()) != "pixels":
        raise ValueError("El importador de H553 espera XY histórico en píxeles.")
    declared_path = Path(str(compact["source_video"].item()))
    video = file_path(video_path or declared_path) if video_path or declared_path.is_file() else None
    video_hash = receipt["clip_sha256"]
    if video and store.sha256(video) != video_hash:
        raise ValueError("El video histórico no coincide con el recibo H553.")
    # The historical dense receipt links the independent crop and source dimensions.
    geometry = None
    for evidence_path, expected in (receipt.get("evidencia") or {}).items():
        candidate = (ROOT / evidence_path).resolve()
        if candidate.is_file() and candidate.is_relative_to(ROOT) and store.sha256(candidate) == expected:
            evidence = store.read_json(candidate)
            if evidence.get("source_dimensions"):
                geometry = evidence
                break
    if video is None and (geometry is None or not (fps or geometry.get("source_fps"))):
        raise ValueError("Indicá el video original o un recibo con dimensiones y una frecuencia histórica.")
    options = {"profile": "h553_xy_import", "artifacts": hashes, "receipt_sha256": store.sha256(receipt_path),
               "stride": int(compact["frame_stride"]), "fps_estimated": fps or (geometry or {}).get("source_fps")}
    identity = {"status": "historico_acreditado_por_muestra", "track": str(compact["selected_signer"].item())}
    source = {"type": "historical_h553", "path": str(video) if video else None, "sha256": video_hash,
              "identity": identity}
    name = str(compact["id"].item())
    item_id = store.package_id(name, store.identity([source, options]))
    if (root / item_id).exists():
        return store.Package(root / item_id, verify=True).path
    writer = store.PointWriter(root, item_id, name, source, options)
    xy = np.zeros((len(indices), 553, 2), dtype=np.float32)
    scores = np.zeros((len(indices), 553), dtype=np.float32)
    xy[:, KP79], xy[:, H553_EXTRA] = compact["keypoints_xy"], extra["extra_xy"]
    scores[:, KP79], scores[:, H553_EXTRA] = compact["scores"], extra["extra_scores"]
    physical = compact.get("physical_point_mask", np.zeros((len(indices), 79), bool)).copy()
    mask_indices, span = compact.get("physical_point_mask_indices"), compact.get("physical_point_mask_frame_span")
    if mask_indices is not None and len(mask_indices):
        physical[np.ix_((indices >= span[0]) & (indices < span[1]), mask_indices)] = True
    visible = np.zeros_like(scores, dtype=bool)
    visible[:, KP79] = ~physical
    visible[:, H553_EXTRA] = ~extra["extra_physical_point_mask"]
    clocks = Counter()
    try:
        stream = video_frames(video) if video else None
        with contextlib.closing(stream) if stream else contextlib.nullcontext():
            frame = next(stream, None) if stream else None
            for i, expected_index in enumerate(indices.tolist()):
                while frame is not None and frame.index < expected_index:
                    frame = next(stream, None)
                if stream is not None:
                    if frame is None or frame.index != expected_index:
                        raise ValueError("El reloj original no contiene una muestra histórica.")
                    width, height = frame.bgr.shape[1::-1]
                    clock = clock_row(frame, frame.segment_id)
                    clock_source = frame.clock_source
                else:
                    width, height = geometry["source_dimensions"]
                    clock = {
                        "frame_index": np.int64(expected_index), "timestamp_us": np.int64(round(expected_index * 1e6 / options["fps_estimated"])),
                        "segment_id": np.int32(0), "time_valid": np.bool_(False), "pts_valid": np.bool_(False),
                        "pts": np.int64(0), "time_base_num": np.int64(0), "time_base_den": np.int64(0),
                        "sample_aspect_num": np.int32(1), "sample_aspect_den": np.int32(1),
                        "capture_monotonic_ns": np.int64(0),
                    }
                    clock_source = "estimated"
                native = (scores[i] > 0) & np.isfinite(xy[i]).all(axis=1)
                xyz = np.zeros((553, 3), dtype=np.float32)
                xyz[native, :2] = xy[i, native] / [width, height]
                valid = np.zeros_like(xyz, dtype=bool)
                valid[native, :2] = True
                writer.append({**clock, "native_xyz": xyz, "native_valid": valid, "scores": scores[i],
                               "score_valid": native, "point_usable": native & visible[i] & verified[i],
                               "image_size": np.asarray([width, height], np.int32),
                               "roi_xyxy": np.asarray(receipt.get("roi") or [0, 0, width, height], np.int32)})
                clocks[clock_source] += 1
        path = writer.publish(completed=True, capabilities={"xyz": "xy_only", "area": "H553 anterior"},
                              clock_sources=dict(clocks))
        review = (geometry or {}).get("review") or {}
        if review.get("reference"):
            write_dataset(path, writer.manifest, {
                "text": review["reference"], "clip_id": name, "provenance": review.get("reference_source"),
                "recording": review.get("source_recording"), "split": geometry.get("split"),
                "published_spans": review.get("published_spans"),
            })
        return path
    finally:
        writer.discard()


def batch_entries(paths, manifest_path=None) -> list[dict]:
    if manifest_path:
        manifest = file_path(manifest_path)
        if manifest.suffix.lower() == ".jsonl":
            import json
            entries = [json.loads(line) for line in manifest.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
        else:
            entries = store.read_json(manifest)
            if isinstance(entries, dict):
                entries = entries.get("videos")
        if not isinstance(entries, list) or not all(isinstance(entry, dict) and entry.get("path") for entry in entries):
            raise ValueError("El manifiesto debe incluir una lista de videos con el campo path.")
        return [dict(entry, base=manifest.parent) for entry in entries]
    result = []
    for value in paths:
        path = (ROOT / Path(value).expanduser()).resolve()
        if path.is_dir():
            result.extend({"path": file} for file in sorted(path.rglob("*"))
                          if file.is_file() and file.suffix.lower() in VIDEO_EXTENSIONS and not file.name.startswith("."))
        else:
            result.append({"path": path})
    if not result:
        raise ValueError("No se encontraron videos para procesar.")
    return result


def frame_metadata(row, index: int) -> dict:
    from .capture import BLENDSHAPES
    expressions = {k: float(v) for k, v, valid in zip(BLENDSHAPES, row.get("face_blendshapes", ()),
                                                       row.get("face_blendshapes_valid", ())) if valid and np.isfinite(v)}
    return {
        "face_expression": expressions,
        "index": index, "frame_index": int(row["frame_index"]), "timestamp_us": int(row["timestamp_us"]),
        "width": int(row["image_size"][0]), "height": int(row["image_size"][1]),
        "sample_aspect_num": int(row.get("sample_aspect_num", 1)),
        "sample_aspect_den": int(row.get("sample_aspect_den", 1)),
        "segment_id": int(row["segment_id"]),
        "time_valid": bool(row["time_valid"]), "pts_valid": bool(row.get("pts_valid", False)),
        "roi": row.get("roi_xyxy", np.zeros(4, dtype=int)).tolist(),
    }


def json_frame(row, index: int) -> dict:
    xyz = row["native_xyz"]
    usable = row["point_usable"]
    rscores = row.get("scores")
    score_valid = row.get("score_valid")
    result = frame_metadata(row, index)
    if "hand_surface" in row:
        result["hand_surface"] = row["hand_surface"].tolist()
    result["xy"] = [point[:2].tolist() if valid else None for point, valid in zip(xyz, usable)]
    if rscores is not None and score_valid is not None:
        result["scores"] = [float(value) if valid else None for value, valid in zip(rscores, score_valid)]
    if "native_valid" in row:
        result["native_xyz"] = [[float(value) if valid else None for value, valid in zip(point, mask)]
                                for point, mask in zip(xyz, row["native_valid"])]
        result["usable"] = usable.tolist()
    if "pose_world_xyz" in row and "hand_world_xyz" in row:
        result["world"] = {
            "pose": np.where(row["pose_world_valid"] & usable[:33, None], row["pose_world_xyz"], None).tolist(),
            "hands": np.where(row["hand_world_valid"] & usable[511:].reshape(2, 21, 1),
                              row["hand_world_xyz"], None).tolist(),
        }
    return result


class JobRunner:
    def __init__(self, root: Path, model: Path = DEFAULT_MODEL):
        self.root, self.model = root, model
        root.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None
        self.job: dict | None = None
        self.images: dict[int, bytes] = {}

    def update(self, **fields):
        with self.lock:
            self.job.update(fields)

    def result(self, **fields):
        with self.lock:
            self.job["results"] = [*self.job["results"], fields]

    def cards(self) -> list[dict]:
        cards = []
        for path in sorted(self.root.iterdir(), key=lambda item: item.stat().st_mtime, reverse=True):
            if not path.is_dir() or path.name.startswith(".") or not (path / "manifest.json").is_file():
                continue
            try:
                cards.append(store.Package(path).card())
            except (OSError, ValueError, KeyError) as error:
                LOG.warning("Paquete omitido %s: %s", path.name, error)
        return cards

    def state(self) -> dict:
        with self.lock:
            job = None if self.job is None else dict(self.job)
        return {"job": job, "packages": self.cards()}

    def live_image(self, index: int | None):
        with self.lock:
            if not self.images:
                raise FileNotFoundError("Todavía no hay vista de la captura.")
            if index is None:
                index = next(reversed(self.images))
            if index not in self.images:
                raise FileNotFoundError("El cuadro ya no se encuentra en la vista en vivo.")
            return index, self.images[index]

    def latest(self, frame, jpeg):
        with self.lock:
            self.images[frame["index"]] = jpeg
            while len(self.images) > 6:
                del self.images[next(iter(self.images))]
            self.job["latest"] = frame

    def reset_latest(self):
        with self.lock:
            self.images.clear()
            self.job["latest"] = None

    def start(self, spec: dict) -> None:
        mode = spec.get("mode")
        if mode not in {"video", "batch", "camera", "convert", "import_h553"}:
            raise ValueError("Modo de trabajo desconocido.")
        if spec.get("profile", "tasks") not in {"tasks", "legacy"}:
            raise ValueError("Perfil de MediaPipe desconocido.")
        with self.lock:
            if self.thread is not None and self.thread.is_alive():
                raise RuntimeError("Hay una captura o un lote en curso.")
            self.stop_event = threading.Event()
            self.images.clear()
            self.job = {"mode": mode, "state": "running", "message": "Preparando trabajo…",
                        "processed": 0, "total": None, "results": [], "latest": None, "saved": False}
            self.thread = threading.Thread(target=self.run, args=(spec,), daemon=True, name="lsa-studio-job")
            self.thread.start()

    def stop(self) -> None:
        with self.lock:
            if self.thread is not None and self.thread.is_alive():
                self.stop_event.set()
                self.job["state"] = "stopping"
                self.job["message"] = "Cerrando la captura o pausando la cola…"

    def run(self, spec):
        try:
            mode = spec["mode"]
            profile = spec.get("profile", "tasks")
            if mode in {"batch", "video"}:
                self.run_videos(spec, profile)
                return
            progress = lambda count: self.update(processed=count)
            if mode == "camera":
                index = spec.get("camera", 0)
                if type(index) is not int or not 0 <= index <= 32:
                    raise ValueError("El índice de cámara debe estar entre 0 y 32.")
                self.update(message=f"Capturando cámara {index}. Detener guarda los puntos.")
                path, _ = run_capture("camera", index, self.root, self.model, profile, self.stop_event, progress,
                                      self.latest, roi=roi_tuple(spec.get("roi")))
                if path is None:
                    self.update(state="paused", message="Cámara cerrada antes de obtener un cuadro.")
                    return
                if spec.get("convert", True):
                    self.update(message="Convirtiendo la captura guardada…")
                    convert_package(path, progress=progress)
            elif mode == "convert":
                path = self.root / store.asset_name(spec["package_id"])
                self.update(message="Convirtiendo el paquete de puntos…")
                convert_package(path, progress=progress, stop=self.stop_event)
            else:
                paths = spec.get("paths", [])
                if len(paths) != 2 or not spec.get("receipt"):
                    raise ValueError("La importación necesita KP79, H553 y su recibo de huellas.")
                path = import_h553(*paths, spec["receipt"], spec.get("video_path"), self.root, spec.get("fps"))
                convert_package(path, progress=progress, stop=self.stop_event)
            card = store.Package(path).card()
            self.result(**card, state="complete")
            self.update(state="complete", message="Paquete disponible en el visor.", processed=card["frames"], saved=True)
        except InterruptedError:
            self.update(state="paused", message="Trabajo pausado. Podés retomarlo desde los paquetes guardados.")
        except Exception as error:
            LOG.exception("Trabajo detenido")
            self.update(state="error", message=str(error))

    def run_videos(self, spec, profile):
        paths = spec.get("paths", [])
        if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
            raise ValueError("Ingresá las rutas de los videos como texto.")
        entries = batch_entries(paths, spec.get("batch_manifest"))
        if spec["mode"] == "video" and len(entries) != 1:
            raise ValueError("El modo video recibe un archivo por vez.")
        self.update(total=len(entries))
        failures = 0
        for number, entry in enumerate(entries):
            if self.stop_event.is_set():
                break
            entry = {**entry}
            base = entry.pop("base", ROOT)
            for key in ("roi", "track_receipt", "stride", "subtitle", "reference_subtitles", "recording", "split"):
                if spec.get(key) is not None:
                    entry.setdefault(key, spec[key])
            name = str(entry.get("name") or Path(entry["path"]).name)
            self.reset_latest()
            self.update(message=f"{number + 1}/{len(entries)} · {name}", processed=0)
            progress = lambda count: self.update(processed=count)
            try:
                item = video_input(entry, base)
                path, reused = run_capture("video", item, self.root, self.model, profile, self.stop_event,
                                           progress, self.latest)
                if path is None:
                    break
                if spec.get("convert", True) and not self.stop_event.is_set():
                    convert_package(path, progress=progress, stop=self.stop_event)
                card = store.Package(path).card()
                self.result(**card, state="reused" if reused else "complete")
                self.update(saved=True)
            except InterruptedError:
                break
            except Exception as error:
                failures += 1
                LOG.warning("No se pudo procesar %s: %s", name, error)
                self.result(id=f"error-{number}", name=name, message=str(error), state="error")
        if self.stop_event.is_set():
            self.update(state="paused", message="Trabajo pausado. Volvé a ejecutar la misma entrada para reanudar.")
        elif failures:
            self.update(state="error" if failures == len(entries) else "partial",
                        message=f"Procesamiento finalizado con {failures} error(es).")
        else:
            self.update(state="complete", message="Procesamiento finalizado.")
