"""Seal local browser observations as native point packets without inventing video provenance."""

from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import re

import numpy as np

from . import packages
from .capture_geometry import square_pixel_size
from .tensor_topology import BLENDSHAPES, MAX_GAP_US, POINT_COUNT, WORLD_CONTINUITY_RECIPE, WORLD_SLOTS


SCHEMA = "lsa-browser-sequence/1"
NATIVE_FILE_SCHEMA = "lsa-browser-file-h553/1"
WEBCODECS_PROOF_SCHEMA = "lsa-webcodecs-source/1"
NATIVE_CLOCK = "container_pts"
NATIVE_VIDEO_CODECS = {"webcodecs-avc1": "h264", "webcodecs-hvc1": "hevc"}
MAX_FRAMES = 1800
MAX_BYTES = 128 * 1024**2
CLOCKS = {"browser_media_time": True, "browser_current_time": False}
MAX_JS_INTEGER = (1 << 53) - 1
INT64_MIN = -(1 << 63)
INT64_MAX = (1 << 63) - 1
DETECTOR_SETTINGS = {"schema": "lsa-mediapipe-web-recipe/1", "delegate": "CPU", "running_mode": "VIDEO",
                     "face_blendshapes": True, "pose_segmentation": False, "reflected_by_app": False}
DETECTOR_HASHES = ("model_sha256", "bundle_sha256", "wasm_loader_sha256", "wasm_binary_sha256")


def integer(value, minimum=0, maximum=MAX_JS_INTEGER):
    return type(value) is int and minimum <= value <= maximum


def numeric(value, minimum=-1_000_000, maximum=1_000_000):
    return type(value) in (int, float) and minimum <= value <= maximum and math.isfinite(value)


def _decimal_int64(value, minimum=INT64_MIN):
    if not isinstance(value, str) or re.fullmatch(r"(?:0|-?[1-9][0-9]{0,18})", value) is None:
        raise ValueError("Los PTS y la base nativa requieren cadenas decimales de 64 bits.")
    number = int(value)
    if not minimum <= number <= INT64_MAX:
        raise ValueError("Los PTS o la base nativa están fuera de rango.")
    return number


def vector(values, count, width, *, probability=False):
    native = np.zeros((count, width), dtype=np.float32)
    valid = np.zeros_like(native, dtype=bool)
    if values is None:
        return native, valid
    if not isinstance(values, list) or len(values) > count:
        raise ValueError("Forma inválida en la observación del navegador.")
    bounds = (0, 1) if probability else (-1_000_000, 1_000_000)
    for slot, coords in enumerate(values):
        if coords is None:
            continue
        fields = [coords] if width == 1 else coords
        if not isinstance(fields, list) or len(fields) != width:
            raise ValueError("Componentes del punto del navegador inválidas.")
        for axis, value in enumerate(fields):
            if value is None:
                continue
            if not numeric(value, *bounds):
                raise ValueError("Coordenada o puntuación del navegador inválida.")
            native[slot, axis], valid[slot, axis] = value, True
    return native, valid


def points(frame):
    rows = frame["points"]
    if not isinstance(rows, list) or len(rows) > POINT_COUNT:
        raise ValueError("La observación debe tener como máximo 553 puntos.")
    slots = [None] * POINT_COUNT
    usable = np.zeros(POINT_COUNT, dtype=bool)
    for item in rows:
        if (not isinstance(item, list) or len(item) != 5 or not integer(item[0], 0, POINT_COUNT - 1)
                or slots[item[0]] is not None or not integer(item[4], 0, 1)):
            raise ValueError("Punto H553 inválido o duplicado en la grabación del navegador.")
        index, x, y, z, seen = item
        if x is None and y is None and z is None:
            raise ValueError("Una fila de punto necesita al menos una coordenada disponible.")
        if seen and not (numeric(x, 0, 1) and numeric(y, 0, 1)):
            raise ValueError("Un punto marcado utilizable necesita XY dentro del cuadro.")
        slots[index] = [x, y, z]
        usable[index] = bool(seen)
    xyz, valid = vector(slots, POINT_COUNT, 3)
    return xyz, valid, usable


def anatomy(frame):
    world = frame.get("world")
    pose, hands = None, [None, None]
    if world is not None:
        if not isinstance(world, dict) or not isinstance(world.get("hands"), list) or len(world["hands"]) != 2:
            raise ValueError("La pose world y las dos manos requieren bloques separados.")
        pose, hands = world.get("pose"), world["hands"]
    pose_xyz, pose_valid = vector(pose, 33, 3)
    hand_parts = [vector(hand, 21, 3) for hand in hands]
    hand_xyz, hand_valid = (np.stack(columns) for columns in zip(*hand_parts))
    expression = frame.get("face_expression", {})
    if not isinstance(expression, dict) or expression.keys() - set(BLENDSHAPES):
        raise ValueError("Coeficientes faciales del navegador desconocidos.")
    blend, blend_valid = vector([expression.get(key) for key in BLENDSHAPES], len(BLENDSHAPES), 1,
                               probability=True)
    visibility, visibility_valid = vector(frame.get("pose_visibility"), 33, 1, probability=True)
    presence, presence_valid = vector(frame.get("pose_presence"), 33, 1, probability=True)
    score = np.zeros(POINT_COUNT, dtype=np.float32)
    score_valid = np.zeros(POINT_COUNT, dtype=bool)
    score[:33] = np.maximum(visibility[:, 0], presence[:, 0])
    score_valid[:33] = (visibility_valid | presence_valid)[:, 0]
    return {"pose_world_xyz": pose_xyz, "pose_world_valid": pose_valid, "hand_world_xyz": hand_xyz,
            "hand_world_valid": hand_valid, "face_blendshapes": blend[:, 0], "face_blendshapes_valid": blend_valid[:, 0],
            "pose_visibility": visibility[:, 0], "pose_visibility_valid": visibility_valid[:, 0],
            "pose_presence": presence[:, 0], "pose_presence_valid": presence_valid[:, 0],
            "scores": score, "score_valid": score_valid}


def browser_payload(path: Path) -> tuple[dict, str]:
    with path.open("rb") as source:
        raw = source.read(MAX_BYTES + 1)
    if not raw or len(raw) > MAX_BYTES:
        raise ValueError("La grabación del navegador debe pesar entre 1 byte y 128 MiB.")
    try:
        payload = json.loads(raw.decode("utf-8-sig"))
    except (ValueError, UnicodeError, RecursionError) as error:
        raise ValueError("No se pudo leer la grabación JSON del navegador.") from error
    if (not isinstance(payload, dict) or payload.get("schema") not in (SCHEMA, NATIVE_FILE_SCHEMA)
            or payload.get("word_sign_alignment") is not None):
        raise ValueError("Elegí una secuencia H553 grabada en el Explorador.")
    if "detector" in payload:
        recipe = payload["detector"]
        if (not isinstance(recipe, dict) or recipe.keys() != DETECTOR_SETTINGS.keys() | set(DETECTOR_HASHES)
                or any(type(recipe[key]) is not type(value) or recipe[key] != value
                       for key, value in DETECTOR_SETTINGS.items())
                or any(not isinstance(recipe[key], str) or re.fullmatch("[a-f0-9]{64}", recipe[key]) is None
                       for key in DETECTOR_HASHES)):
            raise ValueError("Receta de MediaPipe inválida.")
    return payload, hashlib.sha256(raw).hexdigest()


@dataclass(frozen=True)
class _NativeCapture:
    name: str
    source: dict
    width: int
    height: int
    frames: list
    rotation: int
    base: tuple[int, int]
    aspect: Fraction
    detector_size: tuple[int, int]
    detector: dict | None


def _native_file_header(data):
    name, source = data.get("name"), data.get("source")
    width, height, frames = data.get("width"), data.get("height"), data.get("frames")
    if (not isinstance(name, str) or not name.strip() or len(name) > 255 or data.get("mode") != "video"
            or not integer(width, 1, 16384) or not integer(height, 1, 16384)
            or not isinstance(source, dict) or not isinstance(frames, list) or not 2 <= len(frames) <= MAX_FRAMES
            or not integer(source.get("frame_count"), 2, MAX_FRAMES) or source["frame_count"] != len(frames)
            or not isinstance(source.get("decoder"), str) or source["decoder"] not in NATIVE_VIDEO_CODECS
            or data.get("source_start_us") not in (None, 0)):
        raise ValueError("Manifiesto H553 nativo del navegador inválido.")
    video_hash, size = source.get("sha256"), source.get("byte_size")
    aspect_num, aspect_den = source.get("sample_aspect_num"), source.get("sample_aspect_den")
    rotation = source.get("rotation", 0)
    if type(rotation) is not int or rotation not in (0, 90, 180, 270):
        raise ValueError("La rotación horaria declarada debe ser 0°, 90°, 180° o 270°.")
    if (not isinstance(video_hash, str) or re.fullmatch(r"[a-f0-9]{64}", video_hash) is None or not integer(size, 1)
            or not integer(aspect_num, 1, (1 << 31) - 1) or not integer(aspect_den, 1, (1 << 31) - 1)):
        raise ValueError("Huella, tamaño o aspecto de píxel del MP4 inválidos.")
    base = (_decimal_int64(source.get("time_base_num"), 1), _decimal_int64(source.get("time_base_den"), 1))
    aspect = Fraction(aspect_num, aspect_den)
    expected_detector = square_pixel_size(width, height, aspect)
    if "detector_image_size" in source:
        detector_size = source["detector_image_size"]
        if (not isinstance(detector_size, list) or len(detector_size) != 2
                or not all(integer(value, 1, 16384) for value in detector_size)
                or tuple(detector_size) != expected_detector):
            raise ValueError("El tamaño de imagen del detector no coincide con el ráster MP4 a píxel cuadrado.")
    return _NativeCapture(name, source, width, height, frames, rotation, base, aspect, expected_detector,
                          data.get("detector"))


def _native_clock(frame, index, previous_segment):
    if not isinstance(frame, dict):
        raise ValueError("Cuadro H553 nativo del navegador inválido.")
    segment = frame.get("segment_id")
    if (not integer(frame.get("index")) or not integer(frame.get("timestamp_us"))
            or frame.get("clock_source") != NATIVE_CLOCK or frame.get("time_valid") is not True
            or frame.get("pts_valid", True) is not True
            or not integer(segment, previous_segment, previous_segment + 1) or (index == 0 and segment != 0)):
        raise ValueError("Índice, tramo o reloj H553 nativo inválido.")
    return _decimal_int64(frame.get("pts")), frame["timestamp_us"], segment


def _write_native_file(native, digest, root, verified_frames, progress, *, video=None):
    source = native.source
    fingerprint = [digest, NATIVE_FILE_SCHEMA, WORLD_CONTINUITY_RECIPE]
    source_info = {"type": "video", "sha256": source["sha256"], "byte_size": source["byte_size"],
                   "capture_origin": "browser_file", "browser_capture_sha256": digest,
                   "browser_decoder": source["decoder"], "identity": {"status": "captura_navegador_sin_pista_acreditada"}}
    if video is None:
        source_info["native_clock_verifier"] = "webcodecs_browser"
        fingerprint.append(WEBCODECS_PROOF_SCHEMA)
    else:
        source_info["path"] = str(video)
    if "rotation" in source:
        source_info["rotation"] = native.rotation
    image = np.asarray([native.width, native.height], dtype=np.int32)
    roi = np.asarray([0, 0, native.width, native.height], dtype=np.int32)
    detector_geometry = {}
    if "detector_image_size" in source:
        source_info["detector_image_size"] = list(native.detector_size)
        detector_geometry["detector_image_size"] = np.asarray(native.detector_size, dtype=np.int32)
    # Step one uses the endpoints. No unsampled support is asserted between them.
    world_interior = np.zeros(len(WORLD_SLOTS), dtype=bool)
    item_id = packages.package_id(native.name, packages.identity(fingerprint))
    writer = packages.PointWriter(root, item_id, native.name, source_info, {
        "profile": "holistic_tasks_web", "format": NATIVE_FILE_SCHEMA, "stride": 1,
        "intermediate_support": WORLD_CONTINUITY_RECIPE,
        **({"detector": native.detector} if native.detector is not None else {}),
    })
    count = 0
    try:
        with closing(verified_frames) as frames:
            for index, (frame, (pts, stamp, segment)) in enumerate(frames):
                xyz, valid, usable = points(frame)
                writer.append({
                    "native_xyz": xyz, "native_valid": valid, "point_usable": usable, "detector_xyz": xyz,
                    "timestamp_us": np.int64(stamp), "frame_index": np.int64(index),
                    "segment_id": np.int32(segment), "time_valid": np.bool_(True), "pts_valid": np.bool_(True),
                    "pts": np.int64(pts), "time_base_num": np.int64(native.base[0]),
                    "time_base_den": np.int64(native.base[1]), "sample_aspect_num": np.int32(native.aspect.numerator),
                    "sample_aspect_den": np.int32(native.aspect.denominator), "image_size": image, "roi_xyxy": roi,
                    "dense_between_known": np.bool_(False), "dense_between_world": world_interior,
                    **detector_geometry, **anatomy(frame),
                })
                count += 1
                if not count % 16:
                    progress(count)
        progress(count)
        return writer.publish(completed=True, clock_sources={"pts": count},
                              capabilities={"profile": "holistic_tasks_web", "native_clock_verified": True,
                                            "face_blendshape_names": list(BLENDSHAPES)})
    finally:
        writer.discard()


def _verify_original_file(native, video, before, stop):
    from . import capture

    count = 0
    previous_segment = 0
    previous_stamp = None
    verified_track = None
    codec = NATIVE_VIDEO_CODECS[native.source["decoder"]]
    with closing(capture.video_frames(video)) as decoded:
        for actual in decoded:
            if stop is not None and stop.is_set():
                raise InterruptedError("Importación pausada.")
            if count == len(native.frames):
                raise ValueError("El MP4 contiene más cuadros que la captura nativa del navegador.")
            if not count:
                if actual.mp4_track_id is None or actual.rotation_clockwise is None:
                    raise ValueError("FFmpeg no acreditó la pista y la rotación originales del MP4.")
                verified_track = actual.mp4_track_id
                if capture.mp4_track_rotation(video, verified_track) != native.rotation:
                    raise ValueError("La rotación declarada no coincide con la matriz de pista del MP4.")
            if actual.mp4_track_id != verified_track or actual.rotation_clockwise != native.rotation:
                raise ValueError("La pista o la rotación de FFmpeg no coincide con la orientación MP4 verificada.")
            if actual.video_codec != codec:
                raise ValueError("El códec de la pista MP4 no coincide con el declarado por el navegador.")
            frame = native.frames[count]
            pts, stamp, segment = _native_clock(frame, count, previous_segment)
            if (frame["index"] != count or actual.index != count or actual.clock_source != "pts"
                    or not actual.time_valid or pts != actual.pts or stamp != actual.timestamp_us
                    or (actual.time_base_num, actual.time_base_den) != native.base or actual.sample_aspect != native.aspect
                    or actual.bgr.shape[:2] != (native.height, native.width)):
                raise ValueError(f"El cuadro {count} no coincide con el PTS, reloj o ráster originales del MP4.")
            crossed_gap = previous_stamp is not None and stamp - previous_stamp > MAX_GAP_US
            if segment != previous_segment + crossed_gap:
                raise ValueError(f"El tramo del cuadro {count} no coincide con el reloj original del MP4.")
            yield frame, (pts, stamp, segment)
            previous_stamp = stamp
            previous_segment = segment
            count += 1
    if count != len(native.frames):
        raise ValueError("La captura nativa del navegador contiene más cuadros que el MP4.")
    after = video.stat()
    if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
            after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
        raise ValueError("El MP4 cambió durante la acreditación del reloj.")


def _import_native_file(data, digest, video, root, progress, stop, expected_video_sha256=None):
    native = _native_file_header(data)
    if video is None:
        raise ValueError("La captura nativa del navegador requiere --video con el archivo original MP4 o MOV.")
    video = video.resolve(strict=True)
    if video.suffix.lower() not in (".mp4", ".mov") or not video.is_file():
        raise ValueError("La captura nativa del navegador requiere el archivo original MP4 o MOV.")
    before = video.stat()
    if expected_video_sha256 is not None and expected_video_sha256 != native.source["sha256"]:
        raise ValueError("El SHA-256 del original subido no coincide con el declarado por la captura del navegador.")
    if before.st_size != native.source["byte_size"] or packages.sha256(video) != native.source["sha256"]:
        raise ValueError("El tamaño o SHA-256 del MP4 no coincide con la captura del navegador.")
    verified = _verify_original_file(native, video, before, stop)
    return _write_native_file(native, digest, root, verified, progress, video=video)


def _verify_webcodecs_proof(native, proof):
    source = native.source
    keys = ("sha256", "byte_size", "decoder", "time_base_num", "time_base_den", "sample_aspect_num", "sample_aspect_den")
    expected = {**{key: source[key] for key in keys}, "schema": WEBCODECS_PROOF_SCHEMA,
                "width": native.width, "height": native.height, "rotation": native.rotation}
    if (not isinstance(proof, dict) or any(type(proof.get(key)) is not type(value) or proof[key] != value
                                          for key, value in expected.items())):
        raise ValueError("La geometría, el códec o la huella del original no coincide con el recibo de WebCodecs.")
    detector_size, clock = proof.get("detector_image_size"), proof.get("clock")
    if (not isinstance(detector_size, list) or not all(type(value) is int for value in detector_size)
            or tuple(detector_size) != native.detector_size or not isinstance(clock, list)
            or len(clock) != len(native.frames)):
        raise ValueError("El ráster de MediaPipe o el número de cuadros no coincide con el recibo de WebCodecs.")
    verified = []
    origin, previous_stamp, segment = None, 0, 0
    micros_per_tick = Fraction(1_000_000 * native.base[0], native.base[1])
    for index, (frame, row) in enumerate(zip(native.frames, clock, strict=True)):
        pts, stamp, declared_segment = _native_clock(frame, index, segment)
        expected_row = [str(pts), stamp, declared_segment]
        if (not isinstance(row, list) or len(row) != len(expected_row)
                or any(type(value) is not type(required) or value != required
                       for value, required in zip(row, expected_row, strict=True))):
            raise ValueError(f"El cuadro {index} no coincide con el reloj acreditado por WebCodecs.")
        if origin is None:
            origin = pts
        elif stamp <= previous_stamp:
            raise ValueError("Los tiempos acreditados por WebCodecs deben avanzar.")
        elif stamp - previous_stamp > MAX_GAP_US:
            segment += 1
        if (frame["index"] != index or stamp != round((pts - origin) * micros_per_tick)
                or declared_segment != segment):
            raise ValueError(f"El cuadro {index} no respeta la base de tiempo o el tramo de WebCodecs.")
        verified.append((frame, (pts, stamp, segment)))
        previous_stamp = stamp
    return verified


def import_verified_web_capture(path: Path, root: Path, proof: dict, *, progress=lambda _: None) -> Path:
    """Import using an original-file proof computed inside the current browser worker."""
    data, digest = browser_payload(path)
    if data["schema"] != NATIVE_FILE_SCHEMA:
        raise ValueError("El recibo de WebCodecs requiere una captura nativa de archivo.")
    native = _native_file_header(data)
    verified = _verify_webcodecs_proof(native, proof)
    return _write_native_file(native, digest, root, (frame for frame in verified), progress)


def import_capture(path: Path, root: Path, *, video: Path | None = None, progress=lambda _: None, stop=None,
                   expected_capture_sha256=None, expected_video_sha256=None) -> Path:
    data, digest = browser_payload(path)
    if expected_capture_sha256 is not None and expected_capture_sha256 != digest:
        raise ValueError("El SHA-256 de la captura subida cambió. Volvé a subir la captura original.")
    if data["schema"] == NATIVE_FILE_SCHEMA:
        return _import_native_file(data, digest, video, root, progress, stop, expected_video_sha256)
    if video is not None:
        raise ValueError("El formato histórico conserva sólo el reloj del navegador y no admite --video.")
    name, mode = data.get("name"), data.get("mode")
    source_start = data.get("source_start_us")
    width, height, frames = data.get("width"), data.get("height"), data.get("frames")
    if (not isinstance(name, str) or not name.strip() or len(name) > 255 or mode not in ("video", "camera")
            or not integer(width, 1, 16384) or not integer(height, 1, 16384)
            or (source_start is not None and (mode != "video" or not integer(source_start)))
            or not isinstance(frames, list) or not 2 <= len(frames) <= MAX_FRAMES):
        raise ValueError("Nombre, fuente, dimensiones o cantidad de cuadros del navegador inválidos.")
    item_id = packages.package_id(name, packages.identity([digest, WORLD_CONTINUITY_RECIPE]))
    destination = root / item_id
    if destination.is_dir():
        if packages.Package(destination, verify=True).data["source"].get("browser_capture_sha256") != digest:
            raise ValueError("La huella de la captura importada difiere del paquete existente.")
        return destination
    source = {"type": "browser_capture", "mode": mode, "browser_capture_sha256": digest,
              "identity": {"status": "captura_navegador_sin_pista_acreditada"}}
    if source_start is not None:
        source["browser_source_start_us"] = source_start
    writer = packages.PointWriter(root, item_id, name, source,
                                  {"profile": "holistic_tasks_web", "format": SCHEMA, "stride": 1,
                                   "intermediate_support": WORLD_CONTINUITY_RECIPE,
                                   **({"detector": data["detector"]} if "detector" in data else {})})
    clocks = Counter()
    previous = None
    segment = 0
    image = np.array((width, height), dtype=np.int32)
    roi = np.array((0, 0, width, height), dtype=np.int32)
    world_interior = np.ones(len(WORLD_SLOTS), dtype=bool)  # A browser segment has no discarded source samples.
    try:
        for index, frame in enumerate(frames):
            if stop is not None and stop.is_set():
                raise InterruptedError("Importación pausada.")
            if not isinstance(frame, dict):
                raise ValueError("Cuadro de navegador inválido.")
            stamp, track = frame.get("timestamp_us"), frame.get("segment_id")
            clock, presented = frame.get("clock_source"), frame.get("presented_frames")
            if (not integer(frame.get("index")) or frame["index"] != index or not integer(stamp)
                    or not integer(track) or not isinstance(clock, str) or clock not in CLOCKS
                    or frame.get("time_valid") is not CLOCKS[clock]
                    or frame.get("pts_valid", False) is not False
                    or (presented is not None and not integer(presented))):
                raise ValueError("Índice, tramo o reloj del navegador inválidos.")
            native, valid, usable = points(frame)
            if previous is None:
                if stamp != 0 or track != 0:
                    raise ValueError("El navegador debe exportar reloj y tramo desde cero.")
            else:
                previous_stamp, previous_track, previous_clock, previous_count, previous_seen = previous
                if stamp <= previous_stamp or track < previous_track:
                    raise ValueError("El reloj y los tramos del navegador deben avanzar.")
                complete_window = (presented is not None and previous_count is not None
                                   and presented == previous_count + 1)
                if (track != previous_track or clock != previous_clock or not complete_window
                        or stamp - previous_stamp > MAX_GAP_US or usable.any() != previous_seen):
                    segment += 1
            previous = (stamp, track, clock, presented, bool(usable.any()))
            clocks[clock] += 1
            writer.append({
                "native_xyz": native, "native_valid": valid, "point_usable": usable, "detector_xyz": native,
                "timestamp_us": np.int64(stamp), "frame_index": np.int64(index), "segment_id": np.int32(segment),
                "browser_segment_id": np.int64(track), "time_valid": np.bool_(CLOCKS[clock]), "pts_valid": np.bool_(False),
                "browser_presented_frames": np.int64(presented if presented is not None else 0),
                "browser_presented_frames_valid": np.bool_(presented is not None),
                "image_size": image, "roi_xyxy": roi, "dense_between_world": world_interior, **anatomy(frame),
            })
            if not index % 16:
                progress(index + 1)
        progress(len(frames))
        return writer.publish(completed=True, clock_sources=dict(clocks),
                              capabilities={"profile": "holistic_tasks_web", "face_blendshape_names": list(BLENDSHAPES)})
    finally:
        writer.discard()
