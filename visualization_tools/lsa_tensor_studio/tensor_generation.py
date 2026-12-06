"""Shared NumPy derivation of versioned H553 package tensors."""

from pathlib import Path
import shutil
import tempfile

import numpy as np

from . import packages as store


KP79_FACE = (61, 0, 291, 17, 78, 13, 308, 14, 82, 312,
             70, 63, 105, 66, 336, 296, 334, 293, 33, 133, 362, 263, 1, 2, 98, 327)
KP79_POSE = (11, 12, 13, 14, 15, 16, 0, 2, 5, 7, 8)
KP79 = np.asarray((*range(511, 553), *(33 + n for n in KP79_FACE), *KP79_POSE))
H553_EXTRA = np.asarray((*(33 + n for n in range(478) if n not in KP79_FACE),
                         *(n for n in range(33) if n not in KP79_POSE)))
FACE_COVERAGE_CHANNELS = ("browInnerUp", "eyeBlinkLeft", "eyeBlinkRight", "jawOpen")


def convert_package(path: Path, *, progress=lambda count: None, stop=None) -> dict:
    from . import tensors

    package = store.Package(path, verify=True)
    source = Path(tensors.__file__)
    dependencies = (Path(__file__), source, source.with_name("tensor_topology.py"),
                    source.with_name("mediapipe_edges.json"))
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
    support_totals = None
    interval_totals = np.zeros((len(tensors.SUPPORT_REGIONS), 2), dtype=np.int64)
    world_regions = {"pose": slice(0, 33), "hand_left": slice(33, 54), "hand_right": slice(54, 75)}
    world_totals = {}
    face_totals = None
    good_clock = good_transitions = 0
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
                                   "confidence": "native_score_when_usable",
                                   "xy_mask": "kp79_valid", "confidence_mask": "kp79_scores_valid"}
                first_spaces = spaces
            temporal = set(spaces.get("temporal_arrays", arrays))
            arrays = {key: (value[prefix:] if key in temporal else value) for key, value in arrays.items()}
            support = spaces["region_support"]
            indices = [support["regions"].index(region) for region in tensors.SUPPORT_REGIONS]
            capacity = np.asarray(support["point_count"])[indices]
            usable = arrays["region_support"][:, indices, 0]
            totals = np.column_stack(((usable > 0).sum(0), (usable == capacity).sum(0), usable.sum(0)))
            support_totals = totals if support_totals is None else support_totals + totals
            for i, region in enumerate(tensors.SUPPORT_REGIONS):
                slots = spaces["regions"][region]["slots"]
                checked = arrays["point_transition_xy_valid"][:, slots].all(-1)
                complete = arrays["point_transition_xy"][:, slots].all(-1)
                interval_totals[i] += (checked.sum(), complete.sum())
            if "point_transition_world" in arrays:
                for region, slots in world_regions.items():
                    checked = arrays["point_transition_world_valid"][:, slots].sum()
                    complete = arrays["point_transition_world"][:, slots].sum()
                    world_totals.setdefault(region, np.zeros(2, dtype=np.int64))[:] += (int(checked), int(complete))
            if "face_blendshape_velocity_valid" in arrays:
                reported = arrays["face_blendshapes_valid"].sum(0, dtype=np.int64)
                supported = arrays["face_blendshape_velocity_valid"].sum(0, dtype=np.int64)
                counts = np.stack((reported, supported))
                face_totals = counts if face_totals is None else face_totals + counts
            good_clock += int(arrays["time_valid"].sum())
            good_transitions += int(arrays["good_transition"].sum())
            xy = points["native_xyz"][:, KP79, :2] * points["image_size"][:, None, :]
            usable = points["point_usable"][:, KP79]
            arrays["kp79_xy"] = np.where(usable[:, :, None], xy, 0).astype(np.float32)
            arrays["kp79_valid"] = usable
            scores = points.get("scores", np.zeros_like(points["point_usable"], dtype=np.float32))
            score_valid = points.get("score_valid", np.zeros_like(points["point_usable"]))
            selected = scores[:, KP79]
            arrays["kp79_scores_valid"] = usable & score_valid[:, KP79] & np.isfinite(selected)
            arrays["kp79_scores"] = np.where(arrays["kp79_scores_valid"], selected, 0)
            filename = "tensors.npz" if not chunks else f"tensors-{block['start']:09d}.npz"
            checksum = store.write_npz(stage / filename, arrays)
            chunks.append({"file": filename, "sha256": checksum, "start": block["start"], "end": block["end"]})
            times = combined["timestamp_us"]
            left = max(0, int(np.searchsorted(times, times[-1] - tensors.HISTORY_US)) - 2)
            history = {key: value[left:].copy() for key, value in combined.items()}
            progress(block["end"])
        first_spaces["temporal_arrays"] = sorted(set(first_spaces.get("temporal_arrays", arrays))
                                                | {"kp79_xy", "kp79_valid", "kp79_scores", "kp79_scores_valid"})
        frames = package.data["frames"]
        summary = {"clock_valid_frames": good_clock, "continuous_intervals": good_transitions,
                   "regions": {region: {"frames_any_xy": int(any_seen), "frames_full_xy": int(full),
                                        "xy_fraction": float(total / (frames * possible)),
                                        "intervals_checked_xy": int(checked), "intervals_complete_xy": int(complete)}
                               for region, possible, (any_seen, full, total), (checked, complete)
                               in zip(tensors.SUPPORT_REGIONS, capacity, support_totals, interval_totals)}}
        for region, (checked, complete) in world_totals.items():
            summary["regions"][region].update(world_point_intervals_checked=int(checked),
                                              world_point_intervals_complete=int(complete))
        if face_totals is not None:
            coefficients = first_spaces["face_extras"]["face_blendshapes"]["names"]
            selected = {name: face_totals[:, coefficients.index(name)].tolist()
                        for name in FACE_COVERAGE_CHANNELS}
            summary["face_expression"] = {
                "coefficient_count": len(coefficients),
                "coefficient_samples": int(face_totals[0].sum()),
                "coefficient_intervals": int(face_totals[1].sum()),
                "selected": {name: {"samples": samples, "intervals": intervals}
                             for name, (samples, intervals) in selected.items()},
            }
        store.write_json(stage / "spaces.json", first_spaces)
        descriptor = {
            "schema": "lsa-studio-tensors/1", "directory": name, "frames": package.data["frames"],
            "points_sha256": package.data["points_sha256"], "spaces_sha256": store.sha256(stage / "spaces.json"),
            "chunks": chunks, "recipe_sha256": recipe, "space_version": tensors.SPACE_VERSION, "coverage": summary,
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
