"""Read local video or camera frames and map Holistic landmarks into source space."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from fractions import Fraction
from math import isfinite
from pathlib import Path
import os
from queue import SimpleQueue
import re
import shutil
import subprocess
from threading import Event, Thread
from time import monotonic_ns
from typing import Iterator

import cv2
import numpy as np


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MODEL = ROOT / "safari_prototype/site/vendor/mediapipe/holistic_landmarker.task"
GROUPS = (
    ("pose_landmarks", 0, 33),
    ("face_landmarks", 33, 478),
    ("left_hand_landmarks", 511, 21),
    ("right_hand_landmarks", 532, 21),
)
BLENDSHAPES = tuple("""
_neutral browDownLeft browDownRight browInnerUp browOuterUpLeft browOuterUpRight
cheekPuff cheekSquintLeft cheekSquintRight eyeBlinkLeft eyeBlinkRight eyeLookDownLeft
eyeLookDownRight eyeLookInLeft eyeLookInRight eyeLookOutLeft eyeLookOutRight eyeLookUpLeft
eyeLookUpRight eyeSquintLeft eyeSquintRight eyeWideLeft eyeWideRight jawForward jawLeft
jawOpen jawRight mouthClose mouthDimpleLeft mouthDimpleRight mouthFrownLeft mouthFrownRight
mouthFunnel mouthLeft mouthLowerDownLeft mouthLowerDownRight mouthPressLeft mouthPressRight
mouthPucker mouthRight mouthRollLower mouthRollUpper mouthShrugLower mouthShrugUpper
mouthSmileLeft mouthSmileRight mouthStretchLeft mouthStretchRight mouthUpperUpLeft
mouthUpperUpRight noseSneerLeft noseSneerRight
""".split())
BLENDSHAPE_INDEX = {name: index for index, name in enumerate(BLENDSHAPES)}

TIME_BASE_LOG = re.compile(rb"config in time_base:\s*(\d+)/(\d+), frame_rate:\s*(\d+)/(\d+)")
FRAME_LOG = re.compile(
    rb"n:\s*\d+\s+pts:\s*(\S+).*?sar:\s*(\d+)/(\d+) s:\s*(\d+)x(\d+)"
)


@dataclass(frozen=True)
class Frame:
    bgr: np.ndarray
    index: int
    timestamp_us: int
    pts: int | None = None
    time_base_num: int | None = None
    time_base_den: int | None = None
    time_valid: bool = True
    segment_id: int = 0
    clock_source: str = "unknown"
    sample_aspect_ratio_num: int | None = None
    sample_aspect_ratio_den: int | None = None
    capture_monotonic_ns: int | None = None


def find_ffmpeg() -> str | None:
    configured = os.environ.get("LSA_STUDIO_FFMPEG")
    if configured:
        executable = shutil.which(configured)
        if executable is None:
            raise ValueError("LSA_STUDIO_FFMPEG no apunta a un ejecutable")
        return executable
    executable = shutil.which("ffmpeg")
    if executable:
        return executable
    directory = ROOT / ".venv-gpu/Lib/site-packages/imageio_ffmpeg/binaries"
    candidates = sorted(directory.glob("ffmpeg-*.exe"))
    return str(candidates[0]) if candidates else None


def _ffmpeg_frames(path: Path, executable: str) -> Iterator[Frame]:
    command = [
        executable, "-hide_banner", "-nostdin", "-nostats", "-loglevel", "info",
        "-xerror", "-copyts", "-i", str(path), "-map", "0:V:0",
        "-filter_threads", "1", "-vf", "format=bgr24,showinfo=checksum=0",
        "-fps_mode", "passthrough", "-c:v", "rawvideo", "-threads:v", "1",
        "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1",
    ]
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **options) as proc:
        assert proc.stdout is not None and proc.stderr is not None
        logs: deque[bytes] = deque(maxlen=8)
        metadata: SimpleQueue[bytes | None] = SimpleQueue()

        def collect_metadata():
            try:
                for line in proc.stderr:
                    if b"showinfo" not in line:
                        logs.append(line)
                    elif TIME_BASE_LOG.search(line) or FRAME_LOG.search(line):
                        metadata.put(line)
            finally:
                metadata.put(None)

        reader = Thread(target=collect_metadata, name="lsa-ffmpeg-metadata", daemon=True)
        reader.start()
        base = None
        origin_us = None
        dimensions = None
        step_us = 33333
        last_us = -1
        index = 0
        segment = 0
        try:
            for line in iter(metadata.get, None):
                timing = TIME_BASE_LOG.search(line)
                if timing:
                    num, den, rate_num, rate_den = (int(x) for x in timing.groups())
                    base = Fraction(num, den) if num and den else None
                    if rate_num and rate_den:
                        step_us = max(1, round(Fraction(1000000 * rate_den, rate_num)))
                frame_info = FRAME_LOG.search(line)
                if frame_info is None:
                    continue
                token, sar_num, sar_den, w, h = frame_info.groups()
                width, height = int(w), int(h)
                if dimensions is not None and dimensions != (width, height):
                    raise ValueError("El archivo cambia de resolución durante la decodificación")
                dimensions = width, height
                pts = int(token) if re.fullmatch(rb"-?\d+", token) else None
                raw = proc.stdout.read(width * height * 3)
                if len(raw) != width * height * 3:
                    raise ValueError(f"FFmpeg entregó incompleto el cuadro {index}")
                if pts is not None and base is not None:
                    absolute_us = pts * base * 1000000
                    if origin_us is None:
                        origin_us = absolute_us - (last_us + step_us if index else 0)
                    timestamp_us = round(absolute_us - origin_us)
                    clock_source = "pts"
                    time_valid = timestamp_us > last_us
                    if not time_valid:
                        segment += 1
                        timestamp_us = last_us + step_us
                        origin_us = absolute_us - timestamp_us
                else:
                    timestamp_us = last_us + step_us if index else 0
                    clock_source = "estimated"
                    time_valid = False
                yield Frame(
                    np.frombuffer(raw, dtype=np.uint8).reshape((height, width, 3)),
                    index, timestamp_us, pts, base.numerator if base else None,
                    base.denominator if base else None, time_valid, segment, clock_source,
                    int(sar_num) or None, int(sar_den) or None,
                )
                last_us = timestamp_us
                index += 1
            if proc.wait() != 0 or index == 0:
                detail = b"".join(logs).decode("utf-8", errors="replace").strip().splitlines()
                suffix = detail[-1] if detail else path.name
                raise ValueError(f"FFmpeg no pudo completar el video: {suffix}")
        finally:
            if proc.poll() is None:
                proc.kill()
            reader.join()


def _opencv_frames(path: Path) -> Iterator[Frame]:
    camera = cv2.VideoCapture(str(path))
    try:
        if not camera.isOpened():
            raise ValueError(f"No se pudo abrir el video: {path.name}")
        fps = camera.get(cv2.CAP_PROP_FPS)
        last_us = -1
        index = 0
        while True:
            ok, image = camera.read()
            if not ok:
                break
            position = camera.get(cv2.CAP_PROP_POS_MSEC)
            from_fps = round(index * 1e6 / fps) if isfinite(fps) and fps > 0 else index * 33333
            timestamp_us = round(position * 1000) if isfinite(position) and position >= 0 else from_fps
            if timestamp_us <= last_us:
                timestamp_us = max(last_us + 1, from_fps)
            yield Frame(image, index, timestamp_us, time_valid=False, clock_source="estimated")
            last_us = timestamp_us
            index += 1
        if index == 0:
            raise ValueError(f"El video no contiene cuadros que se puedan abrir: {path.name}")
    finally:
        camera.release()


def video_frames(path: Path) -> Iterator[Frame]:
    path = path.resolve(strict=True)
    if not path.is_file():
        raise ValueError(f"La ruta no corresponde a un video: {path.name}")
    executable = find_ffmpeg()
    if executable:
        yield from _ffmpeg_frames(path, executable)
    else:
        yield from _opencv_frames(path)


def camera_frames(index: int, stopped: Event) -> Iterator[Frame]:
    if index < 0:
        raise ValueError("El índice de cámara debe ser cero o mayor")
    camera = cv2.VideoCapture(index)
    try:
        if not camera.isOpened():
            raise ValueError(f"No se pudo abrir la cámara {index}")
        started = monotonic_ns()
        frame_index = 0
        errors = 0
        while not stopped.is_set():
            ok, image = camera.read()
            captured = monotonic_ns()
            if not ok or image is None:
                errors += 1
                if errors >= 3:
                    raise ValueError(f"La cámara {index} dejó de entregar cuadros")
                stopped.wait(0.04)
                continue
            errors = 0
            if stopped.is_set():
                break
            yield Frame(
                image, frame_index, (captured - started) // 1000,
                clock_source="camera_monotonic", capture_monotonic_ns=captured,
            )
            frame_index += 1
    finally:
        camera.release()


def checked_roi(roi: tuple[int, int, int, int] | None, width: int, height: int) -> tuple[int, int, int, int]:
    if roi is None:
        return 0, 0, width, height
    if len(roi) != 4 or any(not isinstance(v, (int, np.integer)) or isinstance(v, (bool, np.bool_)) for v in roi):
        raise ValueError("El ROI requiere cuatro coordenadas enteras: x0, y0, x1 e y1")
    x0, y0, x1, y1 = (int(value) for value in roi)
    if not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height):
        raise ValueError(f"ROI fuera del cuadro de {width}×{height}: {roi}")
    return x0, y0, x1, y1


def _sequence(result, field: str):
    value = getattr(result, field, None)
    return getattr(value, "landmark", value) if value is not None else ()


def _read_components(points, count: int, names: tuple[str, ...]) -> tuple[np.ndarray, np.ndarray]:
    output = np.zeros((count, len(names)), dtype=np.float32)
    valid = np.zeros_like(output, dtype=bool)
    if not len(points):
        return output, valid
    for axis, name in enumerate(names):
        values = np.asarray([
            getattr(point, name, None) if not hasattr(point, "HasField") or point.HasField(name) else None
            for point in points
        ], dtype=np.float32)
        finite = np.isfinite(values)
        output[:len(points), axis] = np.where(finite, values, 0.0)
        valid[:len(points), axis] = finite
    return output, valid


def landmark_row(result, image_size: tuple[int, int], roi: tuple[int, int, int, int]) -> dict:
    width, height = image_size
    x0, y0, x1, y1 = roi
    origin = np.asarray([x0, y0], dtype=np.float32)
    crop_size = np.asarray([x1 - x0, y1 - y0], dtype=np.float32)
    dimensions = np.asarray(image_size, dtype=np.float32)
    native_xyz = np.zeros((553, 3), dtype=np.float32)
    detector_xyz = np.zeros_like(native_xyz)
    native_valid = np.zeros_like(native_xyz, dtype=bool)
    point_usable = np.zeros(553, dtype=bool)
    counts = []
    for field, offset, count in GROUPS:
        points = _sequence(result, field)
        allowed = (0, 468, 478) if field == "face_landmarks" else (0, count)
        if len(points) not in allowed:
            raise ValueError(f"MediaPipe devolvió {len(points)} puntos para {field}")
        native, mask = _read_components(points, count, ("x", "y", "z"))
        group = slice(offset, offset + count)
        detector_xyz[group], native_xyz[group], native_valid[group] = native, native, mask
        xy = (native[:, :2] * crop_size + origin) / dimensions
        native_xyz[group, :2] = np.where(mask[:, :2], xy, 0.0)
        inside = ((native[:, :2] >= 0) & (native[:, :2] <= 1)).all(axis=-1)
        point_usable[group] = mask[:, :2].all(axis=-1) & inside
        counts.append(len(points))

    quality, quality_valid = _read_components(
        _sequence(result, "pose_landmarks"), 33, ("visibility", "presence"),
    )
    scores = np.zeros(553, dtype=np.float32)
    score_valid = np.zeros(553, dtype=bool)
    scores[:33] = quality.max(axis=1).clip(0.0, 1.0)
    score_valid[:33] = quality_valid.any(axis=1)
    pose_world, pose_world_valid = _world(result, "pose_world_landmarks", 33)
    left = _world(result, "left_hand_world_landmarks", 21)
    right = _world(result, "right_hand_world_landmarks", 21)
    weights = np.zeros(len(BLENDSHAPES), dtype=np.float32)
    weights_valid = np.zeros_like(weights, dtype=bool)
    for category in getattr(result, "face_blendshapes", None) or ():
        index = BLENDSHAPE_INDEX.get(category.category_name)
        if index is not None and category.score is not None and isfinite(category.score):
            weights[index] = category.score
            weights_valid[index] = True
    return {
        "native_xyz": native_xyz,
        "detector_xyz": detector_xyz,
        "native_valid": native_valid,
        "point_usable": point_usable,
        "scores": scores,
        "score_valid": score_valid,
        "pose_visibility": quality[:, 0],
        "pose_visibility_valid": quality_valid[:, 0],
        "pose_presence": quality[:, 1],
        "pose_presence_valid": quality_valid[:, 1],
        "image_size": np.asarray(image_size, dtype=np.int32),
        "roi_xyxy": np.asarray(roi, dtype=np.int32),
        "observed_group_counts": np.asarray(counts, dtype=np.int16),
        "pose_world_xyz": pose_world,
        "pose_world_valid": pose_world_valid,
        "hand_world_xyz": np.stack([left[0], right[0]]),
        "hand_world_valid": np.stack([left[1], right[1]]),
        "face_blendshapes": weights,
        "face_blendshapes_valid": weights_valid,
    }


def _world(result, field: str, count: int) -> tuple[np.ndarray, np.ndarray]:
    values = _sequence(result, field)
    if len(values) not in (0, count):
        raise ValueError(f"MediaPipe devolvió {len(values)} puntos para {field}")
    return _read_components(values, count, ("x", "y", "z"))


def read_tasks_01014_outputs(holistic, packets):
    from mediapipe.framework.formats import landmark_pb2

    # The 0.10.14 SDK reads all seven landmark packets once a face is present.
    # A single absent hand can abort the process inside its native packet getter.
    present = {name: packet for name, packet in packets.items() if not packet.is_empty()}
    normalized_streams = (
        holistic._FACE_LANDMARKS_STREAM_NAME,
        holistic._POSE_LANDMARKS_STREAM_NAME,
        holistic._LEFT_HAND_LANDMARKS_STREAM_NAME,
        holistic._RIGHT_HAND_LANDMARKS_STREAM_NAME,
    )
    world_streams = (
        holistic._POSE_WORLD_LANDMARKS_STREAM_NAME,
        holistic._LEFT_HAND_WORLD_LANDMARKS_STREAM_NAME,
        holistic._RIGHT_HAND_WORLD_LANDMARKS_STREAM_NAME,
    )
    for names, empty_type in (
        (normalized_streams, landmark_pb2.NormalizedLandmarkList),
        (world_streams, landmark_pb2.LandmarkList),
    ):
        for name in names:
            if name not in present:
                present[name] = holistic.packet_creator.create_proto(empty_type())
    return holistic._build_landmarker_result(present)


class Landmarker:
    def __init__(self, model: Path = DEFAULT_MODEL, profile: str = "tasks"):
        if profile not in ("tasks", "legacy"):
            raise ValueError(f"Perfil MediaPipe desconocido: {profile}")
        self.model = Path(model)
        self.profile = profile
        self.capabilities: dict = {}
        self._graph = None
        self._tasks_api_01014 = None
        self._segment = None
        self._last_timestamp_ms = -1

    def __enter__(self):
        import mediapipe as mp

        self._mp = mp
        self._open()
        return self

    def __exit__(self, exc_type, exc, traceback):
        self.close()

    def close(self):
        if self._graph is not None:
            try:
                self._graph.close()
            finally:
                self._graph = None

    def _open(self):
        mp = self._mp
        if self.profile == "tasks":
            vision = mp.tasks.vision
            options = vision.HolisticLandmarkerOptions(
                base_options=mp.tasks.BaseOptions(model_asset_path=str(self.model)),
                running_mode=vision.RunningMode.VIDEO,
                output_face_blendshapes=True,
            )
            self._graph = vision.HolisticLandmarker.create_from_options(options)
            if mp.__version__ == "0.10.14":
                from mediapipe.tasks.python.vision import holistic_landmarker

                self._tasks_api_01014 = holistic_landmarker
        else:
            self._graph = mp.solutions.holistic.Holistic(refine_face_landmarks=True)
        self._last_timestamp_ms = -1
        self.capabilities = {
            "profile": self.profile,
            "mediapipe_version": mp.__version__,
            "delegate": "CPU",
            "target_landmarks": dict((field, count) for field, _, count in GROUPS),
            "face_blendshape_names": list(BLENDSHAPES) if self.profile == "tasks" else [],
            "pose_world": True,
            "hand_world": self.profile == "tasks",
            "native_xyz": "XY normalizado en imagen fuente, Z relativa del detector",
            "detector_xyz": "XYZ normalizado en entrada al detector (ROI)",
            "tracking": "single_person_holistic",
            "score_semantics": "máximo de presencia y visibilidad de pose disponibles",
            "empty_packet_guard": self._tasks_api_01014 is not None,
        }

    def _detect_tasks(self, image, timestamp_ms):
        if self._tasks_api_01014 is None:
            return self._graph.detect_for_video(image, timestamp_ms)
        holistic = self._tasks_api_01014
        packet = holistic.packet_creator.create_image(image).at(timestamp_ms * 1000)
        outputs = self._graph._process_video_data({holistic._IMAGE_IN_STREAM_NAME: packet})
        return read_tasks_01014_outputs(holistic, outputs)

    def detect(self, frame: Frame, roi: tuple[int, int, int, int] | None = None) -> dict:
        if self._graph is None:
            raise RuntimeError("El detector debe estar abierto")
        if self._segment is not None and frame.segment_id != self._segment:
            self.close()
            self._open()
        self._segment = frame.segment_id
        height, width = frame.bgr.shape[:2]
        region = checked_roi(roi, width, height)
        x0, y0, x1, y1 = region
        rgb = cv2.cvtColor(frame.bgr[y0:y1, x0:x1], cv2.COLOR_BGR2RGB)
        if self.profile == "tasks":
            timestamp_ms = max(self._last_timestamp_ms + 1, frame.timestamp_us // 1000)
            image = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
            result = self._detect_tasks(image, timestamp_ms)
            self._last_timestamp_ms = timestamp_ms
        else:
            timestamp_ms = -1
            result = self._graph.process(rgb)
        row = landmark_row(result, (width, height), region)
        from .hand_appearance import measure
        row["hand_surface"] = measure(frame.bgr, row)
        row["detector_timestamp_ms"] = np.int64(timestamp_ms)
        return row
