"""Metadata and small, masked views of the arrays in a studio package."""

from __future__ import annotations

import math

import numpy as np

NAMES = {
    "native_xyz": ("Coordenadas originales", ("punto", "eje"), ("X", "Y", "Z relativa")),
    "detector_xyz": ("Coordenadas en la entrada a MediaPipe", ("punto", "eje"), ("X", "Y", "Z relativa")),
    "pose_world_xyz": ("Pose corporal estimada por MediaPipe", ("punto", "eje"), ("X", "Y", "Z")),
    "hand_world_xyz": ("Espacio 3D local de cada mano", ("mano", "punto", "eje"), ("X", "Y", "Z")),
    "energy": ("Energía media cuadrática", ("ventana", "serie"), None),
    "energy_integral": ("Integral de energía", ("ventana", "serie"), None),
    "energy_coverage": ("Fracción de soporte observado", ("ventana", "serie"), None),
    "relations": ("Relación dirigida en el espacio de señado", ("arista", "componente"), None),
    "relation_image": ("Relación dirigida en el plano de imagen", ("arista", "componente"), None),
    "lagged_covariance": ("Covarianza dirigida de movimiento", ("ventana", "par", "retardo", "origen", "destino"), ("X", "Y")),
    "motion_second_moment": ("Segundo momento del movimiento", ("serie", "eje", "eje"), ("X", "Y")),
    "descriptors": ("Descriptores de articulación", ("descriptor",), None),
    "descriptor_velocity": ("Cambio temporal de los descriptores", ("descriptor",), None),
    "point_signing_xy": ("Puntos en el marco corporal", ("punto", "eje"), ("Izquierda", "Arriba")),
    "point_signing_velocity": ("Velocidad en el marco corporal", ("punto", "eje"), ("Izquierda", "Arriba")),
    "point_signing_acceleration": ("Aceleración en el marco corporal", ("punto", "eje"), ("Izquierda", "Arriba")),
}

MASKS = {
    "native_xyz": "native_valid", "detector_xyz": "detector_valid", "scores": "score_valid",
    "pose_world_xyz": "pose_world_valid", "hand_world_xyz": "hand_world_valid",
    "point_image_xy": "point_image_valid", "point_signing_xy": "point_signing_valid",
    "energy_integral": "energy_valid",
    "kp79_xy": "kp79_valid", "kp79_scores": "kp79_valid",
}


def group(name: str, raw: bool) -> str:
    if raw:
        return "Puntos y reloj originales"
    if name.startswith("region_"):
        return "Articuladores"
    if name.startswith(("relation", "lagged_")):
        return "Relaciones"
    if name.startswith(("energy", "motion_second_")):
        return "Energía y movimiento"
    if name.startswith(("frame_", "point_", "kp79_")):
        return "Marcos y coordenadas"
    return "Descriptores y profundidad local"


def metadata(name, values, spaces, temporal=True, raw=False):
    key = name.removesuffix("_valid")
    description, axes, columns = NAMES.get(key, ("", (), None))
    unit = spaces.get("point_coordinates", {}).get(key, {}).get("unit")
    if key in {"relations", "relation_image"}:
        columns = spaces.get("relations", {}).get("channels", columns)
    elif key.startswith("energy"):
        columns = spaces.get("energy", {}).get("series", columns)
    elif key in {"descriptors", "descriptor_velocity"}:
        columns = spaces.get("descriptors", {}).get("channels", columns)
    elif key == "face_blendshapes":
        columns = spaces.get("face_extras", {}).get(key, {}).get("names", columns)
    elif key.startswith("region_"):
        description = description or "Red de puntos de un articulador"
        if values.ndim >= 3:
            axes = ("punto", "eje")
            columns = ("X", "Y") if values.shape[-1] == 2 else None
    dimensions = values.ndim - int(temporal)
    if len(axes) != dimensions:
        axes = tuple(f"eje {i + 1}" for i in range(dimensions))
    return {"name": f"points:{name}" if raw else name, "dtype": str(values.dtype),
            "temporal": temporal, "group": group(name, raw), "description": description or key,
            "unit": unit, "axes": list(axes), "column_labels": list(columns) if columns else None}


def list_arrays(arrays, spaces, frame_count, *, raw=False):
    temporal = set(arrays if raw else spaces.get("temporal_arrays", arrays))
    return [
        {**metadata(name, values, spaces, name in temporal, raw),
         "shape": [frame_count, *values.shape[1:]] if name in temporal else list(values.shape)}
        for name, values in arrays.items() if values.dtype.kind in "buif"
    ]


def select_array(name, arrays, spaces, offset, outer, *, raw=False):
    if name not in arrays or arrays[name].dtype.kind not in "buif":
        raise KeyError("Tensor desconocido.")
    values = arrays[name]
    temporal = raw or name in spaces.get("temporal_arrays", arrays)
    info = metadata(name, values, spaces, temporal, raw)
    explicit_mask = MASKS.get(name, name + "_valid")
    mask = arrays.get(explicit_mask)
    if name.endswith("_valid") or values.dtype.kind == "b" or mask is None:
        mask = np.ones(values.shape, dtype=bool)
    else:
        mask = np.asarray(mask, dtype=bool)
        while mask.ndim < values.ndim:
            mask = mask[..., None]
        try:
            mask = np.broadcast_to(mask, values.shape)
        except ValueError:
            mask = np.ones(values.shape, dtype=bool)
    if temporal:
        values, mask = values[offset], mask[offset]
    shape = list(values.shape)
    leading = math.prod(shape[:-2])
    if not 0 <= outer < leading:
        raise IndexError("La sección tensorial no existe.")
    axes = info["axes"]
    row_labels = None
    if name.startswith("energy"):
        row_labels = [f"{n} ms" for n in spaces.get("energy", {}).get("windows_ms", [])]
    if name in {"relations", "relation_image"}:
        row_labels = [edge["id"] for edge in spaces.get("relations", {}).get("edges", [])]
    if len(shape) > 2:
        section = np.unravel_index(outer, shape[:-2])
        values, mask, axes = values[section], mask[section], axes[-2:]
    flat = np.asarray(values).reshape(-1)
    valid = np.asarray(mask).reshape(-1) & np.isfinite(flat)
    return {
        **info, "shape": shape, "slice_shape": list(np.shape(values)), "outer": outer, "axes": axes,
        "values": np.where(valid, flat, None).tolist(), "valid": valid.tolist(), "row_labels": row_labels,
    }


def matrix(arrays, regions, offset, source, target, channel):
    if source not in regions or target not in regions:
        raise KeyError("Región anatómica desconocida.")
    if channel not in {"distance", "dx", "dy", "speed"}:
        raise ValueError("Componente de relación desconocida.")
    source_ids = np.asarray(regions[source], dtype=int)
    target_ids = np.asarray(regions[target], dtype=int)
    value_key, mask_key = (("point_signing_velocity", "point_signing_velocity_valid")
                           if channel == "speed" else ("point_signing_xy", "point_signing_valid"))
    xy, mask = arrays[value_key][offset], arrays[mask_key][offset]
    delta = xy[target_ids][None, :, :] - xy[source_ids][:, None, :]
    valid = mask[target_ids][None, :, :] & mask[source_ids][:, None, :]
    if channel in {"dx", "dy"}:
        axis = int(channel == "dy")
        values, valid = delta[:, :, axis], valid[:, :, axis]
    else:
        values, valid = np.linalg.norm(delta, axis=-1), valid.all(axis=-1)
    valid &= np.isfinite(values)
    return {
        "name": f"{source} → {target}", "shape": list(values.shape), "slice_shape": list(values.shape),
        "axes": [source, target], "outer": 0, "unit": "anchos de hombros/s" if channel == "speed" else "anchos de hombros",
        "values": np.where(valid, values, None).ravel().tolist(), "valid": valid.ravel().tolist(),
        "row_labels": source_ids.tolist(), "column_labels": target_ids.tolist(),
    }
