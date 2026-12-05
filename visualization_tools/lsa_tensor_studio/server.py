"""Desktop server and opt-in Wi-Fi sharing for the LSA Tensor Studio viewer."""

from __future__ import annotations

import contextlib
import functools
import io
import json
import logging
import math
import mimetypes
import os
import re
import shutil
import tempfile
import threading
import zipfile
from collections import OrderedDict
from dataclasses import dataclass, field
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address, IPv4Interface, IPv4Network
from pathlib import Path
from secrets import compare_digest, token_urlsafe
from urllib.parse import parse_qs, urlencode, urlsplit

import numpy as np

from . import hand_appearance, hand_motion, jobs, library, packages, tensor_preview

WEB = Path(__file__).with_name("web")
LOG = logging.getLogger(__name__)
MAX_UPLOAD = 4 * 1024**3
WIFI_COOKIE = "lsa_wifi"
PRIVATE_RANGES = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
CLIENT_DISCONNECTED = (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)
MANUS_PREFIX = "/manus-estudio/"
EXPLORER_WEB = "/explorar/visualization_tools/lsa_tensor_studio/web"
EXPLORER_FILES = {
    "index.html", "pages/studio.mjs", "pages/studio.css", "pages/profiles.mjs", "pages/frames.mjs",
    "pages/corpus-browser.mjs", "pages/corpus.mjs", "pages/corpus-native.mjs", "pages/corpus-sequence.mjs", "pages/repos-train.mjs",
    "pages/local-digest.mjs", "pages/prediction.mjs",
    "pages/signer.mjs", "pages/signer-repertoire.mjs", "pages/signer-retrieval.mjs",
    "pages/signer-asr.mjs", "pages/signer-asr-worker.mjs",
    "pages/vendor/asr/transformers.min.js", "pages/vendor/asr/ort-wasm-simd.wasm",
    *("pages/vendor/asr/whisper-tiny/" + file for file in (
        "config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json",
        "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx",
    )),
    "pages/datasets/lsat.json", "pages/datasets/lsa64.json", "pages/datasets/signer-lsat.json",
    "pages/manus-poses.json", "pages/manus-poses.mjs",
    "pages/topology.json", "pages/canonical-face.json", "pages/calibration.mjs", "pages/record-viewport.mjs",
    "pages/subtitulos.mjs", "pages/evaluacion.html", "pages/evaluacion.mjs", "safari_prototype/site/landmarker.mjs",
    "safari_prototype/site/vendor/mediapipe/vision_bundle.mjs", "safari_prototype/site/vendor/mediapipe/holistic_landmarker.task",
    "safari_prototype/site/vendor/mediapipe/wasm/vision_wasm_internal.js",
    "safari_prototype/site/vendor/mediapipe/wasm/vision_wasm_internal.wasm",
}
EXPLORER_POLICY = ("default-src 'self'; img-src 'self' blob: data:; "
                   "connect-src 'self' blob: https://raw.githubusercontent.com https://huggingface.co https://*.hf.co; "
                   "media-src 'self' blob:; style-src 'self'; style-src-attr 'unsafe-inline'; "
                   "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-ancestors 'none'")
STATIC_TYPES = {
    ".js": "text/javascript", ".mjs": "text/javascript", ".bin": "application/octet-stream",
    ".glb": "model/gltf-binary", ".html": "text/html; charset=utf-8", ".wasm": "application/wasm",
}
VIEWER_POLICY = ("default-src 'self'; img-src 'self' blob:; connect-src 'self' blob:; "
                 "style-src 'self'; script-src 'self'; frame-ancestors 'none'")
# Allow only the bundled import map and the two legacy entry point redirects.
MANUS_INLINE_SCRIPT = {
    "index.html": "6p13ug9Y/2TWPZMF0aIT0xv2TqxNkp62hhuZFDN2uAM=",
    "manos.html": "0yNCJmNr8vgUp6BwTaR5tPKS/z6eCLNt42v02ht6FK0=",
    "personajes/index.html": "gUhNCrnrO9ckOhrFjhwoNZUEv2wPgGDLw+LDI64A1sI=",
}


def static_type(path: Path) -> str:
    return STATIC_TYPES.get(path.suffix) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"


def manus_file(name: str) -> Path:
    # proyecto.json is also the allowlist used by the studio's source ZIP export.
    root = WEB.resolve() / "manus-estudio"
    manifest = (root / "proyecto.json").resolve()
    if not manifest.is_relative_to(root) or name not in packages.read_json(manifest)["files"]:
        raise FileNotFoundError("Recurso del estudio desconocido.")
    path = (root / name).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise FileNotFoundError("Recurso del estudio desconocido.")
    return path


@dataclass(frozen=True)
class WifiAccess:
    network: IPv4Network
    key: str = field(default_factory=lambda: token_urlsafe(24), repr=False)

    def accepts_key(self, candidate: str) -> bool:
        return candidate.isascii() and compare_digest(self.key, candidate)


def wifi_binding(value: str) -> tuple[str, WifiAccess]:
    interface = IPv4Interface(value)
    for network in PRIVATE_RANGES:
        if interface.ip in network:
            allowed = interface.network if "/" in value else network
            if allowed.subnet_of(network):
                key = os.environ.get("LSA_STUDIO_WIFI_KEY")
                if key is not None and not re.fullmatch(r"[A-Za-z0-9_-]{32}", key):
                    raise ValueError("La clave de sesión Wi-Fi debe tener 32 caracteres válidos.")
                access = WifiAccess(allowed) if key is None else WifiAccess(allowed, key)
                return str(interface.ip), access
    raise ValueError("Indicá una dirección IPv4 privada de esta PC y, si corresponde, su prefijo local.")


def wifi_card(card: dict) -> dict:
    public = {name: value for name, value in card.items() if name != "source"}
    public["name"] = Path(str(card["name"]).replace("\\", "/")).name
    return public


@functools.lru_cache(maxsize=8)
def _load_chunk(path: Path, expected: str, mtime_ns: int, size: int):
    if packages.sha256(path) != expected:
        raise ValueError(f"El archivo cambió desde su exportación: {path.name}.")
    return packages.read_npz(path)


def load_chunk(directory: Path, chunk: dict):
    path = directory / packages.asset_name(chunk["file"])
    stat = path.stat()
    return _load_chunk(path, chunk["sha256"], stat.st_mtime_ns, stat.st_size)


_motion_cache = OrderedDict()
_motion_lock = threading.Lock()
_motion_cache_budget = 64 * 1024**2


def _load_motion(path, points_digest, profile_version):
    package = packages.Package(path)
    references = packages.read_json(path / "hand-profile.json") if profile_version is not None else None
    if references and (references.get("schema") != "lsa-hand-profile/1"
                       or references.get("points_sha256") != points_digest):
        references = None
    def blocks():
        for chunk in package.data["chunks"]:
            arrays = load_chunk(path, chunk)
            yield arrays, hand_appearance.surface_block(package, chunk, arrays)
    return hand_motion.build_motion(blocks(), references, frame_count=package.data["frames"])


def motion_track(package):
    manifest = package.path / "hand-surface" / "manifest.json"
    version = manifest.stat().st_mtime_ns if manifest.is_file() else None
    profile = package.path / "hand-profile.json"
    profile_version = profile.stat().st_mtime_ns if profile.is_file() else None
    key = package.path, package.data["points_sha256"], version, profile_version
    # Several browser requests can arrive together when opening a clip. Build
    # one timeline. An unusually long timeline occupies the cache by itself.
    with _motion_lock:
        if key in _motion_cache:
            _motion_cache.move_to_end(key)
            return _motion_cache[key][0]
        result = _load_motion(package.path, package.data["points_sha256"], profile_version)
        size = sum(seg.points.nbytes + seg.inferred.nbytes + seg.opposition.nbytes + seg.roll.nbytes
                   + seg.pressure.nbytes + seg.swapped.nbytes + 220 * len(seg.contacts)
                   + sum(420 * (len(left) + len(right)) for left,right in seg.contacts)
                   for seg in result.segments if seg is not None)
        _motion_cache[key] = result, size
        while len(_motion_cache)>1 and (len(_motion_cache)>3 or sum(v[1] for v in _motion_cache.values())>_motion_cache_budget):
            _motion_cache.popitem(last=False)
        return result


@functools.lru_cache(maxsize=32)
def check_source(path: Path, expected: str, mtime_ns: int, size: int) -> None:
    if packages.sha256(path) != expected:
        raise ValueError("El video original difiere de la huella del paquete.")


def locate(chunks, index: int):
    for chunk in chunks:
        if chunk["start"] <= index < chunk["end"]:
            return chunk, index - chunk["start"]
    raise IndexError("Índice de cuadro fuera del paquete.")


def tensor_assets(package):
    manifest = package.derived()
    directory = package.path / manifest["directory"]
    spaces = directory / "spaces.json"
    if packages.sha256(spaces) != manifest["spaces_sha256"]:
        raise ValueError("Cambió la definición de espacios tensoriales.")
    return manifest, directory, packages.read_json(spaces)


def masked_json(values, mask):
    if values.size == 0:
        return values.tolist()
    return np.where(mask & np.isfinite(values), values, None).tolist()


def relation_distances(spaces):
    relations = spaces["relations"]
    names = relations.get("channels", ["dx", "dy", "distance"])
    channel = next((i for i, name in enumerate(names) if name in {"distance", "distance_xy"}), 2)
    edges = relations["edges"]
    indices = [i for i, edge in enumerate(edges) if edge["source"] < 553 and edge["target"] < 553]
    return channel, indices, [edges[i] for i in indices]


class Preview:
    def __init__(self):
        self.lock = threading.Lock()
        self.stream = None
        self.source = None
        self.index = -1
        self.cache = OrderedDict()

    def close(self):
        if self.stream is not None:
            self.stream.close()
            self.stream = None

    def jpeg(self, source: Path, index: int) -> bytes:
        import cv2
        from .capture import video_frames

        version = source.stat().st_mtime_ns, source.stat().st_size
        key = source, version, index
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                return self.cache[key]
            if self.stream is None or (source, version) != self.source or self.index >= index:
                self.close()
                self.stream = video_frames(source)
                self.source, self.index = (source, version), -1
            try:
                for frame in self.stream:
                    self.index = frame.index
                    if self.index >= index:
                        break
                else:
                    raise FileNotFoundError("El video ya no tiene el cuadro solicitado.")
                if self.index != index:
                    raise FileNotFoundError("El decodificador no entregó el índice solicitado.")
                image = frame.bgr
                if image.shape[1] > 1600:
                    ratio = 1600 / image.shape[1]
                    image = cv2.resize(image, (1600, max(1, round(image.shape[0] * ratio))))
                success, data = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 86])
                if not success:
                    raise ValueError("No se pudo generar la vista del cuadro.")
            except Exception:
                self.close()
                raise
            self.cache[key] = data.tobytes()
            while len(self.cache) > 24:
                self.cache.popitem(last=False)
            return self.cache[key]


class StudioData:
    def __init__(self, runner: jobs.JobRunner):
        self.runner = runner
        self.preview = Preview()

    def package(self, identifier) -> packages.Package:
        return packages.Package(self.runner.root / packages.asset_name(identifier))

    def card(self, package):
        card = package.card()
        card["points_sha256"] = package.data["points_sha256"]
        card["tensor_index_sha256"] = packages.sha256(package.path / "derived.json") if card["has_tensors"] else None
        card["library"] = library.descriptor(package, library.index(self.runner.root).get(package.path.name))
        if card["frames"] <= 2500:
            times = [load_chunk(package.path, chunk)["timestamp_us"] for chunk in package.data["chunks"]]
            card["timestamps_us"] = np.concatenate(times).tolist()
        return card

    def row(self, package, index):
        point_chunk, offset = locate(package.data["chunks"], index)
        points = load_chunk(package.path, point_chunk)
        row = {name: values[offset] for name, values in points.items()}
        appearance = hand_appearance.surface_block(package, point_chunk, points)
        if appearance is not None:
            row["hand_surface"] = appearance[offset]
        return row

    def frame(self, package, index):
        row = self.row(package, index)
        value = jobs.json_frame(row, index)
        value["hand_motion"] = motion_track(package).frame(index)
        if not package.card()["has_tensors"]:
            return value
        index_data, directory, spaces = tensor_assets(package)
        chunk, offset = locate(index_data["chunks"], index)
        arrays = load_chunk(directory, chunk)
        value["energy"] = masked_json(arrays["energy"][offset], arrays["energy_valid"][offset])
        value["energy_coverage"] = arrays["energy_coverage"][offset].tolist()
        if "relations" in arrays:
            values = arrays["relations"][offset]
            valid = arrays["relations_valid"][offset]
            channel, indices, edges = relation_distances(spaces)
            value["relations"] = [
                {"source": edge["source"], "target": edge["target"], "type": edge["kind"],
                 "value": float(values[i, channel])}
                for i, edge in zip(indices, edges) if valid[i, channel]
            ]
        return value

    def avatar_frames(self, package, start, end, *, links=False):
        """Length-prefixed JSON clock/projection, then little-endian float32 coordinates per frame."""
        if not 0 <= start < end <= package.data["frames"] or end - start > 16:
            raise ValueError("El bloque de reproducción debe contener entre 1 y 16 cuadros del paquete.")
        frames, edges = [], []
        payload = bytearray()
        derived = None
        motion = motion_track(package)
        if links and package.card()["has_tensors"]:
            derived, directory, spaces = tensor_assets(package)
            channel, indices, edges = relation_distances(spaces)
        for index in range(start, end):
            row = self.row(package, index)
            frame = jobs.frame_metadata(row, index)
            frame["hand_motion"] = motion.frame(index)
            if "hand_surface" in row:
                frame["hand_surface"] = row["hand_surface"].tolist()
            usable = row["point_usable"]
            xyz = np.where(usable[:, None] & row["native_valid"], row["native_xyz"], np.nan)
            payload.extend(xyz.astype("<f4", copy=False).tobytes())
            frame["world"] = "pose_world_xyz" in row and "hand_world_xyz" in row
            if frame["world"]:
                for key, support in (("pose", usable[:33]), ("hand", usable[511:].reshape(2, 21))):
                    mask = row[f"{key}_world_valid"] & support[..., None]
                    world = np.where(mask, row[f"{key}_world_xyz"], np.nan)
                    payload.extend(world.astype("<f4", copy=False).tobytes())
            if derived:
                chunk, offset = locate(derived["chunks"], index)
                arrays = load_chunk(directory, chunk)
                distances = np.full(len(edges), np.nan, dtype="<f4")
                if "relations" in arrays:
                    valid = arrays["relations_valid"][offset, indices, channel]
                    distances[valid] = arrays["relations"][offset, indices, channel][valid]
                payload.extend(distances.tobytes())
            frames.append(frame)
        header = packages.canonical({"version": 1, "frames": frames,
                                     "edges": [[e["source"], e["target"]] for e in edges]})
        header += b" " * (-len(header) % 4)
        return len(header).to_bytes(4, "little") + header + payload

    def curves(self, package):
        derived, directory, spaces = tensor_assets(package)
        indices, times, values, coverage = [], [], [], []
        step = max(1, math.ceil(derived["frames"] / 1200))
        for tensor_chunk, point_chunk in zip(derived["chunks"], package.data["chunks"], strict=True):
            if (tensor_chunk["start"], tensor_chunk["end"]) != (point_chunk["start"], point_chunk["end"]):
                raise ValueError("Los bloques de puntos y de tensores tienen índices distintos.")
            start, end = tensor_chunk["start"], tensor_chunk["end"]
            sample = np.array([n - start for n in range(start, end)
                               if n % step == 0 or n + 1 == derived["frames"]], dtype=int)
            if not sample.size:
                continue
            points, tensor = load_chunk(package.path, point_chunk), load_chunk(directory, tensor_chunk)
            indices.extend((sample + start).tolist())
            times.extend(points["timestamp_us"][sample].tolist())
            values.extend(masked_json(tensor["energy"][sample], tensor["energy_valid"][sample]))
            coverage.extend(tensor["energy_coverage"][sample].tolist())
        return {**spaces["energy"], "indices": indices, "timestamps_us": times,
                "energy": values, "energy_coverage": coverage}

    def tensor_catalog(self, package):
        from .tensors import topology

        points = load_chunk(package.path, package.data["chunks"][0])
        raw_spaces = {"face_extras": {"face_blendshapes": {
            "names": package.data.get("capabilities", {}).get("face_blendshape_names"),
        }}}
        regions = topology()["regions"]
        arrays = tensor_preview.list_arrays(points, raw_spaces, package.data["frames"], raw=True)
        if package.card()["has_tensors"]:
            derived, directory, spaces = tensor_assets(package)
            values = load_chunk(directory, derived["chunks"][0])
            arrays = tensor_preview.list_arrays(values, spaces, package.data["frames"]) + arrays
            regions = spaces["topology"]["regions"]
        return {"arrays": arrays, "regions": regions}

    def tensor_slice(self, package, index, name, outer):
        if name.startswith("points:"):
            chunk, offset = locate(package.data["chunks"], index)
            points = load_chunk(package.path, chunk)
            raw_spaces = {"face_extras": {"face_blendshapes": {
                "names": package.data.get("capabilities", {}).get("face_blendshape_names"),
            }}}
            return tensor_preview.select_array(name[7:], points, raw_spaces, offset, outer, raw=True)
        derived, directory, spaces = tensor_assets(package)
        chunk, offset = locate(derived["chunks"], index)
        return tensor_preview.select_array(name, load_chunk(directory, chunk), spaces, offset, outer)

    def tensor_matrix(self, package, index, source, target, channel):
        derived, directory, spaces = tensor_assets(package)
        chunk, offset = locate(derived["chunks"], index)
        regions = spaces["topology"]["regions"]
        return tensor_preview.matrix(load_chunk(directory, chunk), regions, offset, source, target, channel)

    def jpeg(self, package, index):
        source = package.source
        if not source or not source.is_file():
            raise FileNotFoundError("El video original no está disponible.")
        stat = source.stat()
        check_source(source, package.data["source"]["sha256"], stat.st_mtime_ns, stat.st_size)
        row = self.row(package, index)
        return self.preview.jpeg(source, int(row["frame_index"]))

    def interval(self, package, start: int, end: int, output):
        if not 0 <= start < end <= package.data["frames"]:
            raise ValueError("El intervalo debe estar dentro del paquete, con final exclusivo.")
        has_tensors = package.card()["has_tensors"]
        if has_tensors:
            derived, directory, spaces = tensor_assets(package)
            temporal = set(spaces["temporal_arrays"])
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
            receipt = {
                "schema": "lsa-studio-interval/1", "source_package": package.data["id"],
                "source_points_sha256": package.data["points_sha256"], "start": start, "end": end,
                "derivations": "recortadas_del_paquete_con_su_historia", "source_manifest": package.data,
                "blocks": [],
            }
            for slot, block in enumerate(package.data["chunks"]):
                lo, hi = max(start, block["start"]), min(end, block["end"])
                if lo >= hi:
                    continue
                selected = slice(lo - block["start"], hi - block["start"])
                arrays = load_chunk(package.path, block)
                name = f"keypoints-{lo:09d}.npz"
                with archive.open(name, "w") as handle:
                    data = io.BytesIO()
                    np.savez_compressed(data, **{key: value[selected] for key, value in arrays.items()})
                    handle.write(data.getbuffer())
                part = {"start": lo, "end": hi, "points": name}
                if has_tensors:
                    arrays = load_chunk(directory, derived["chunks"][slot])
                    name = f"tensors-{lo:09d}.npz"
                    data = io.BytesIO()
                    np.savez_compressed(data, **{key: value[selected] if key in temporal else value
                                               for key, value in arrays.items()})
                    archive.writestr(name, data.getbuffer().tobytes())
                    part["tensors"] = name
                receipt["blocks"].append(part)
            if has_tensors:
                receipt["source_tensor_recipe_sha256"] = derived["recipe_sha256"]
                archive.write(directory / "spaces.json", arcname="spaces.json")
            archive.writestr("interval.json", packages.canonical(receipt))


def make_handler(data: StudioData, wifi: WifiAccess | None = None):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, form, *args):
            if wifi is None:
                LOG.debug(form, *args)

        def check_local(self):
            host = self.headers.get("Host", "")
            if wifi:
                address, port = self.server.server_address
                allowed = {f"{address}:{port}", address} if port == 80 else {f"{address}:{port}"}
                valid = host in allowed and IPv4Address(self.client_address[0]) in wifi.network
            else:
                parts = host.split(":")
                valid = parts[0] in {"127.0.0.1", "localhost"} and len(parts) <= 2
            if not valid:
                raise PermissionError("Usá la dirección local del visor.")
            origin = self.headers.get("Origin")
            if origin and origin != f"http://{host}":
                raise PermissionError("El visor sólo acepta operaciones del sitio local.")

        def wifi_session(self):
            cookie = SimpleCookie()
            try:
                cookie.load(self.headers.get("Cookie", ""))
            except CookieError:
                return False
            session = cookie.get(WIFI_COOKIE)
            return bool(session and wifi.accepts_key(session.value))

        def wifi_access(self, url):
            query = parse_qs(url.query)
            key = query.get("clave", [""])[0] if url.path == "/acceso" else ""
            if wifi.accepts_key(key):
                destination = urlencode({name: query[name][0] for name in ("package", "view", "dataset") if name in query})
                self.begin(HTTPStatus.SEE_OTHER, "text/plain", 0, {
                    "Location": "/" + ("?" + destination if destination else ""),
                    "Set-Cookie": f"{WIFI_COOKIE}={wifi.key}; Path=/; HttpOnly; SameSite=Lax",
                })
                return
            status = HTTPStatus.FORBIDDEN if key else HTTPStatus.OK
            self.send((WEB / "wifi-access.html").read_bytes(), "text/html; charset=utf-8", status)

        def begin(self, status, content_type, length, headers=None, *, policy=VIEWER_POLICY):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", policy)
            for key, value in (headers or {}).items():
                self.send_header(key, str(value))
            self.end_headers()

        def send(self, body, content_type, status=HTTPStatus.OK, headers=None):
            self.begin(status, content_type, len(body), headers)
            self.wfile.write(body)

        def json(self, value, status=HTTPStatus.OK):
            self.send(packages.canonical(value), "application/json; charset=utf-8", status)

        def error_response(self, error):
            if isinstance(error, PermissionError):
                status = HTTPStatus.FORBIDDEN
            elif isinstance(error, (FileNotFoundError, IndexError)):
                status = HTTPStatus.NOT_FOUND
            elif isinstance(error, (ValueError, KeyError, TypeError)):
                status = HTTPStatus.BAD_REQUEST
            elif isinstance(error, RuntimeError):
                status = HTTPStatus.CONFLICT
            else:
                LOG.exception("Error del visor")
                status = HTTPStatus.INTERNAL_SERVER_ERROR
            with contextlib.suppress(OSError):
                message = str(error)
                if wifi and status in {HTTPStatus.NOT_FOUND, HTTPStatus.INTERNAL_SERVER_ERROR}:
                    message = "El recurso guardado no está disponible."
                self.json({"error": message}, status)

        def do_GET(self):
            try:
                self.check_local()
                if wifi:
                    url = urlsplit(self.path)
                    if url.path == "/acceso" or url.path == "/" and not self.wifi_session():
                        self.wifi_access(url)
                        return
                    if url.path != "/style.css" and not self.wifi_session():
                        raise PermissionError("Abrí el enlace de acceso por Wi-Fi.")
                    if url.path in {"/api/live-image", "/api/download"}:
                        raise PermissionError("Este acceso permite consultar paquetes guardados.")
                self.get_resource()
            except CLIENT_DISCONNECTED:
                return
            except Exception as error:
                self.error_response(error)

        def get_resource(self):
            url = urlsplit(self.path)
            query = {key: value[0] for key, value in parse_qs(url.query).items()}
            resource = url.path
            if resource.startswith(EXPLORER_WEB + "/"):
                resource = resource[len(EXPLORER_WEB):]
            elif resource.startswith("/explorar/"):
                name = resource[len("/explorar/"):] or "index.html"
                if name not in EXPLORER_FILES:
                    raise FileNotFoundError("Recurso del explorador desconocido.")
                path = WEB.parents[2] / name
                with path.open("rb") as file:
                    self.begin(HTTPStatus.OK, static_type(path), os.fstat(file.fileno()).st_size, policy=EXPLORER_POLICY)
                    shutil.copyfileobj(file, self.wfile, 256 * 1024)
                return
            if resource.startswith(MANUS_PREFIX):
                name = resource[len(MANUS_PREFIX):]
                if not name or name.endswith("/"):
                    name += "index.html"
                path = manus_file(name)
                policy = VIEWER_POLICY
                if name in MANUS_INLINE_SCRIPT:
                    policy = ("default-src 'self'; img-src 'self' blob: data:; connect-src 'self' blob:; "
                              "style-src 'self'; style-src-attr 'unsafe-inline'; "
                              f"script-src 'self' 'sha256-{MANUS_INLINE_SCRIPT[name]}'; frame-ancestors 'self'")
                with path.open("rb") as resource:
                    self.begin(HTTPStatus.OK, static_type(path), os.fstat(resource.fileno()).st_size, policy=policy)
                    shutil.copyfileobj(resource, self.wfile, 256 * 1024)
                return
            static = {
                "/", "/index.html", "/app.js", "/viewer.js", "/library-view.js", "/style.css", "/tensor-view.js", "/model3d.js",
                "/model3d.css", "/avatar-materials.js", "/avatar-motion.js", "/hand-kinematics.js",
                "/hand-surface.js", "/hand-tissue.js", "/hand-optics.js", "/anthropometry.js", "/pose-derivatives.js", "/hand-reconstruction.js",
                "/body-anatomy.js", "/face-anatomy.js",
                "/manus-hand.js", "/manus-skin.js", "/manus-lod.js", "/assets/manus/left.glb", "/assets/manus/right.glb",
                "/assets/manus/left-thickness.bin", "/assets/manus/right-thickness.bin", "/assets/manus/skin-dark.jpg",
                "/assets/manus/CREDITOS.md", "/assets/manus/LICENSE-hands.md",
                "/assets/referencias-mano/palma.png", "/assets/referencias-mano/dorso.png",
                "/assets/referencias-mano/canto.png", "/assets/referencias-mano/pinza.png",
                "/avatar-blender.js", "/assets/avatar-blender.glb", "/assets/knit-blender.png",
                "/vendor/three/three.module.min.js", "/vendor/three/three.core.min.js",
                "/vendor/three/GLTFLoader.js", "/vendor/three/BufferGeometryUtils.js",
                "/vendor/three/LICENSE", "/studio-bridge.js",
            }
            if resource in static:
                path = WEB / (resource.strip("/") or "index.html")
                content = path.read_bytes()
                if wifi and path.name == "index.html":
                    content = content.replace(b"<body>", b'<body class="wifi-view">', 1)
                self.send(content, static_type(path))
                return
            if resource != url.path:
                raise FileNotFoundError("Recurso del explorador desconocido.")
            if url.path == "/api/state":
                if query.get("summary") == "1":
                    with data.runner.lock:
                        job = None if wifi or data.runner.job is None else dict(data.runner.job)
                    self.json({"job": job, "library_version": library.version(data.runner.root)})
                elif wifi:
                    self.json({"job": None, "packages": [wifi_card(card) for card in data.runner.cards()]})
                else:
                    self.json(data.runner.state())
                return
            if url.path == "/api/library":
                self.json({"packages": library.cards(data.runner.root)})
                return
            if url.path == "/api/topology":
                from .tensors import topology
                self.json(topology())
                return
            if url.path == "/api/live-image":
                index, jpeg = data.runner.live_image(int(query["index"]) if "index" in query else None)
                self.send(jpeg, "image/jpeg", headers={"X-Frame-Index": index})
                return
            package = data.package(query["id"])
            if url.path == "/api/package":
                card = data.card(package)
                self.json(wifi_card(card) if wifi else card)
            elif url.path == "/api/web-sequence":
                from .web_sequence import export_sequence
                reference = library.descriptor(package, library.index(data.runner.root).get(package.path.name))
                sequence = export_sequence(package, reference)
                name = f"{package.path.name}-secuencia.json"
                self.send(packages.canonical(sequence), "application/json; charset=utf-8",
                          headers={"Content-Disposition": f'attachment; filename="{name}"'})
            elif url.path == "/api/frame":
                self.json(data.frame(package, int(query["index"])))
            elif url.path == "/api/avatar-frames":
                body = data.avatar_frames(package, int(query["start"]), int(query["end"]),
                                          links=query.get("links") == "1")
                self.send(body, "application/octet-stream")
            elif url.path == "/api/image":
                index = int(query["index"])
                self.send(data.jpeg(package, index), "image/jpeg", headers={"X-Frame-Index": index})
            elif url.path == "/api/curves":
                self.json(data.curves(package))
            elif url.path == "/api/tensor-index":
                self.json(data.tensor_catalog(package))
            elif url.path == "/api/tensor":
                self.json(data.tensor_slice(package, int(query["index"]), query["name"], int(query.get("outer", "0"))))
            elif url.path == "/api/matrix":
                self.json(data.tensor_matrix(package, int(query["index"]), query["source"], query["target"],
                                             query.get("channel", "distance")))
            elif url.path == "/api/subtitles":
                from .subtitles import get_subtitles
                self.json(get_subtitles(package))
            elif url.path == "/api/download":
                self.download(package, query)
            else:
                raise FileNotFoundError("Ruta desconocida.")

        def download(self, package, query):
            kind = query["file"]
            formats = {"manifest": "json", "spaces": "json", "dataset": "jsonl",
                       "points": "zip", "tensors": "zip", "interval": "zip"}
            extension = formats.get(kind)
            if extension is None:
                raise ValueError("Tipo de exportación desconocido.")
            with tempfile.TemporaryFile(dir=data.runner.root) as output:
                if kind == "interval":
                    data.interval(package, int(query["start"]), int(query["end"]), output)
                else:
                    package.download(kind, output)
                length = output.tell()
                output.seek(0)
                filename = f"{package.data['id']}-{kind}.{extension}"
                self.begin(HTTPStatus.OK, "application/zip" if extension == "zip" else "application/json",
                           length, {"Content-Disposition": f'attachment; filename="{filename}"'})
                for chunk in iter(lambda: output.read(1024 * 1024), b""):
                    self.wfile.write(chunk)

        def do_POST(self):
            try:
                try:
                    self.check_local()
                    if wifi:
                        raise PermissionError("Las operaciones de extracción se hacen desde el visor de la PC.")
                except PermissionError:
                    self.discard_small_rejected_post()
                    raise
                url = urlsplit(self.path)
                if url.path == "/api/input":
                    self.receive_video(parse_qs(url.query).get("name", [""])[0])
                    return
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("La operación necesita un mensaje JSON.")
                size = int(self.headers.get("Content-Length", "0"))
                if not 1 <= size <= 1024 * 1024:
                    raise ValueError("Mensaje JSON ausente o demasiado grande.")
                spec = json.loads(self.rfile.read(size))
                if not isinstance(spec, dict):
                    raise ValueError("Se esperaba un objeto JSON.")
                if url.path == "/api/start":
                    data.runner.start(spec)
                elif url.path == "/api/stop":
                    data.runner.stop()
                elif url.path == "/api/subtitles":
                    from .subtitles import attach_subtitles
                    identifier = parse_qs(url.query)["id"][0]
                    self.json(attach_subtitles(data.package(identifier), spec["text"], spec["format"],
                                               spec.get("offset_ms", 0), spec.get("name")))
                    return
                else:
                    raise FileNotFoundError("Ruta desconocida.")
                self.json({"accepted": True}, HTTPStatus.ACCEPTED)
            except CLIENT_DISCONNECTED:
                return
            except Exception as error:
                self.error_response(error)

        def discard_small_rejected_post(self):
            # Closing a socket with an unread body can drop the 403 on Windows.
            length = self.headers.get("Content-Length", "")
            if (not re.fullmatch(r"[0-9]{1,4}", length) or not 0 < int(length) <= 4096
                    or self.headers.get("Expect") or self.headers.get("Transfer-Encoding")):
                return
            timeout = self.connection.gettimeout()
            self.connection.settimeout(0.15)
            try:
                with contextlib.suppress(OSError):
                    self.rfile.read(int(length))
            finally:
                self.connection.settimeout(timeout)

        def receive_video(self, name):
            if not name or name != Path(name).name or any(char in name for char in '/\\:\x00'):
                raise ValueError("Nombre de video inválido.")
            suffix = Path(name).suffix.lower()
            if suffix not in jobs.VIDEO_EXTENSIONS:
                raise ValueError("El archivo seleccionado necesita una extensión de video compatible.")
            length = int(self.headers.get("Content-Length", "0"))
            if not 1 <= length <= MAX_UPLOAD:
                raise ValueError("La copia local acepta videos de hasta 4 GiB. Para videos mayores, usá la ruta.")
            directory = data.runner.root / ".inputs"
            directory.mkdir(exist_ok=True)
            with tempfile.TemporaryDirectory(dir=directory) as staging:
                temporary = Path(staging) / "incoming"
                remaining = length
                with temporary.open("wb") as handle:
                    while remaining:
                        block = self.rfile.read(min(remaining, 1024 * 1024))
                        if not block:
                            raise ValueError("La lectura del archivo local se interrumpió.")
                        handle.write(block)
                        remaining -= len(block)
                digest = packages.sha256(temporary)
                dest = directory / digest[:24]
                dest.mkdir(exist_ok=True)
                stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", Path(name).stem).strip(" .")
                reserved = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
                            *(f"LPT{i}" for i in range(1, 10))}
                safe = ((stem[:120] if stem and stem.split(".")[0].upper() not in reserved
                         else packages.package_id(name, digest)) + suffix)
                result = dest / safe
                if not result.exists():
                    temporary.replace(result)
            self.json({"path": str(result), "name": name}, HTTPStatus.CREATED)

    return Handler


class StudioHTTPServer(ThreadingHTTPServer):
    # The browser opens the avatar modules and assets in parallel.
    request_queue_size = 64


def create_server(runner: jobs.JobRunner, port: int = 8767, *, wifi: str | None = None):
    data = StudioData(runner)
    address, access = wifi_binding(wifi) if wifi else ("127.0.0.1", None)
    server = StudioHTTPServer((address, port), make_handler(data, access))
    data.wifi_url = f"http://{address}:{server.server_port}/acceso?clave={access.key}" if access else None
    return server, data


def serve(runner: jobs.JobRunner, port: int = 8767, *, wifi: str | None = None) -> None:
    server, data = create_server(runner, port, wifi=wifi)
    try:
        if data.wifi_url:
            print(f"Acceso Wi-Fi al visor LSA: {data.wifi_url}", flush=True)
        else:
            print(f"Visor LSA en http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        runner.stop()
        server.server_close()
        data.preview.close()
