"""Optional screen-space evidence for avatar fitting. Positions remain immutable."""
from functools import lru_cache
import hashlib

import cv2
import numpy as np

from . import packages


def section_edges(strip):
    """Find both half-contrast boundaries using the local tissue and background.

    Chroma dominates under directional light. On low-chroma backgrounds the
    luminance channel can still contribute when its local contrast is sufficient.
    """
    mid = len(strip)//2
    skin = np.median(strip[mid-2:mid+3],axis=0)
    edges, confidence = [], []
    for samples in (strip[mid::-1],strip[mid:]):
        outside = np.median(samples[-4:],axis=0)
        weights = np.array([.10,1.,1.]) if np.linalg.norm(outside[1:]-skin[1:])>7 else np.array([.46,.75,.75])
        step = (outside-skin)*weights
        strength = np.linalg.norm(step)
        if strength < 9:
            return None
        fraction = ((samples-skin)*weights) @ step / (strength*strength)
        crossing = np.flatnonzero((fraction[2:-1] >= .49) & (fraction[3:] >= .49))
        if not len(crossing):
            return None
        j = int(crossing[0]+2)
        if j < 4 or j > mid-2:
            return None
        edge = j-1+np.clip((.49-fraction[j-1])/max(.001,fraction[j]-fraction[j-1]),0,1)
        spread = np.median(np.abs(fraction[-4:]-1))+np.median(np.abs(fraction[:4]))
        edges.append(edge)
        confidence.append(min(1.,strength/17)/(1+2*spread))
    if min(edges) < .35*max(edges):
        return None
    return mid-edges[0],mid+edges[1],min(confidence)


def measure(bgr, row):
    """Columns: joint width / H, nail offset, nail confidence, pad width / H, edge confidence."""
    height, width = bgr.shape[:2]
    result = np.zeros((2, 5, 5), dtype=np.float32)
    for side, offset in enumerate((511, 532)):
        xy = row["native_xyz"][offset:offset + 21, :2] * (width, height)
        valid = row["point_usable"][offset:offset + 21]
        if not valid[[5, 17]].all():
            continue
        span = np.linalg.norm(xy[5] - xy[17])
        if span < 16:
            continue
        # Sample all transverse strips in one small texture lookup per hand.
        origins, normals, radii, slots = [], [], [], []
        for digit in range(5):
            base = 1 + 4 * digit
            if not valid[base:base+4].all():
                continue
            a, b, c, d = xy[base:base+4]
            for station, (center, tangent) in enumerate(((c if digit == 0 else b,
                                                         d-b if digit == 0 else c-a),
                                                        (.35*c+.65*d, d-c))):
                length = np.linalg.norm(tangent)
                if length < 5:
                    continue
                radius = float(np.clip(span * (.38 if digit == 0 else .34), 7, 105))
                normal = np.array((-tangent[1], tangent[0])) / length
                ends = center + np.array([-radius, radius])[:, None] * normal
                if (ends < 0).any() or (ends >= (width-1, height-1)).any():
                    continue
                origins.append(center); normals.append(normal); radii.append(radius)
                slots.append((digit, station))
        if not slots:
            continue
        t = np.linspace(-1, 1, 49, dtype=np.float32)
        coords = np.asarray(origins)[:, None, :] + (np.asarray(radii)[:, None] * t)[..., None] * np.asarray(normals)[:, None, :]
        pixels = cv2.remap(bgr, coords[..., 0].astype('f'), coords[..., 1].astype('f'), cv2.INTER_LINEAR)
        strips = cv2.cvtColor(pixels, cv2.COLOR_BGR2LAB).astype('f')
        edge_quality = np.zeros((5, 2))
        for strip, radius, (digit, station) in zip(strips, radii, slots):
            # Require independently supported edges on both sides with a colour
            # transition away from the tissue. Suppress creases and overlapping skin.
            boundary = section_edges(strip)
            if boundary is None:
                continue
            lo, hi, quality = boundary
            if (hi-lo)*radius/24 > span*(.48 if digit == 0 else .43) or quality < .30:
                continue
            result[side,digit,0 if station == 0 else 3] = (hi-lo)*radius/(24*height)
            edge_quality[digit,station] = quality
            if station == 1 and (hi-lo)*radius/24 >= 10:
                # A bounded lateral cue only when a broad, pale plate is
                # distinguishable from BOTH lateral folds. Highlights are rejected.
                lo, hi = int(np.ceil(lo)), int(np.floor(hi))
                bed = strip[lo+1:hi]
                skin = .5*(bed[:2].mean(axis=0)+bed[-2:].mean(axis=0))
                signal = (bed[:,0]-skin[0])*.55 + (skin[1]-bed[:,1])*.50 + (skin[2]-bed[:,2])*.45
                active = (signal > 5) & (bed[:,0] < 241)
                indices = np.flatnonzero(active)
                if len(indices) < 3 or len(indices) > .85*len(bed) or np.any(np.diff(indices)>1):
                    continue
                shift = (np.average(indices+lo+1, weights=signal[indices]) - (lo+hi)/2)/(.5*(hi-lo))
                result[side,digit,1:3] = np.clip(shift,-1,1), quality*min(.8, float(signal[indices].mean())/25)
        result[side,:,4] = np.max(edge_quality, axis=1)
    return result


@lru_cache(maxsize=8)
def _read_manifest(path, version):
    return packages.read_json(path)


@lru_cache(maxsize=12)
def _read_block(path, digest, version):
    if packages.sha256(path) != digest:
        raise ValueError("Falló la verificación de las mediciones ópticas de las manos.")
    return packages.read_npz(path)["hand_surface"]


def surface_block(package, chunk, arrays):
    if "hand_surface" in arrays:
        return arrays["hand_surface"]
    path = package.path / "hand-surface" / "manifest.json"
    if not path.is_file():
        return None
    manifest = _read_manifest(path, path.stat().st_mtime_ns)
    if manifest.get("points_sha256") != package.data["points_sha256"] or manifest.get("source_sha256") != package.data["source"].get("sha256"):
        return None
    item = manifest["blocks"].get(chunk["file"])
    if not item:
        return None
    block = path.parent / packages.asset_name(item["file"])
    values = _read_block(block, item["sha256"], block.stat().st_mtime_ns)
    if values.shape != (chunk["end"]-chunk["start"], 2, 5, 5):
        raise ValueError("Las mediciones ópticas no coinciden con el bloque de puntos.")
    return values


def measure_package(package):
    from .capture import video_frames
    source = package.source
    if not source or not source.is_file() or packages.sha256(source) != package.data["source"].get("sha256"):
        raise ValueError("Se requiere el video original con su huella acreditada.")
    package.verify()
    directory = package.path / "hand-surface"
    directory.mkdir(exist_ok=True)
    blocks = {}
    frames = video_frames(source)
    try:
        for chunk in package.data["chunks"]:
            points = packages.read_npz(package.path / chunk["file"])
            values = []
            for i, target in enumerate(points["frame_index"]):
                for frame in frames:
                    if frame.index >= target:
                        break
                else:
                    raise ValueError("El video terminó antes de la última observación.")
                if frame.index != target or tuple(points["image_size"][i]) != frame.bgr.shape[1::-1]:
                    raise ValueError("El índice o el tamaño del cuadro óptico no coincide.")
                if points["pts_valid"][i] and (frame.pts is None or not frame.time_base_den or
                    int(points["pts"][i])*int(points["time_base_num"][i])*frame.time_base_den !=
                    frame.pts*frame.time_base_num*int(points["time_base_den"][i])):
                    raise ValueError("El reloj del cuadro óptico no coincide.")
                values.append(measure(frame.bgr, {k: points[k][i] for k in ("native_xyz","point_usable")}))
            result = np.stack(values)
            name = "surface-"+hashlib.sha256(result.tobytes()).hexdigest()[:24]+".npz"
            digest = packages.write_npz(directory/name, {"hand_surface":result})
            blocks[chunk["file"]] = {"file":name,"sha256":digest}
    finally:
        frames.close()
    manifest = {"version":1,"source_sha256":package.data["source"]["sha256"],
                "points_sha256":package.data["points_sha256"],"blocks":blocks}
    packages.write_json(directory/"manifest.json", manifest)
    return manifest
