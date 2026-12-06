"""Euclidean geometry, typed relations and causal energy over Holistic points."""
from dataclasses import dataclass

import numpy as np

from .tensor_topology import (
    BLENDSHAPES, MAX_GAP_US, MIN_ANCHOR_CONFIDENCE, OFFSETS, POINT_COUNT, VIRTUAL_POINTS, WORLD_SLOTS,
    relationship_edges, topology,
)


WINDOWS_MS = (120, 300, 800)
RETARDS_MS = (0, 100, 200)
RETARD_TOLERANCE_MS = 40
MIN_SCALE = 1e-5
MIN_ANCHOR_SINE = 0.08
SPACE_VERSION = "lsa-euclidean-v3"
HISTORY_US = (max(WINDOWS_MS) + RETARD_TOLERANCE_MS) * 1000
SUPPORT_REGIONS = ("pose", "torso", "face", "hand_left", "hand_right", "mouth", "eye_left", "eye_right",
                   "brow_left", "brow_right", "iris_left", "iris_right")


@dataclass(frozen=True)
class Plane:
    origin: np.ndarray
    basis: np.ndarray
    scale: np.ndarray
    valid: np.ndarray

    def apply(self, points, valid):
        values = np.einsum("tpi,tij->tpj", points - self.origin[:, None], self.basis)
        mask = np.broadcast_to(valid.all(-1)[..., None] & self.valid[:, None, None], valid.shape)
        return values / self.scale[:, None, None], mask


def _norm(vector):
    return np.linalg.norm(vector, axis=-1)


def _plane(origin, vector, hint, valid):
    scale = _norm(vector)
    axis_x = vector / np.maximum(scale, MIN_SCALE)[:, None]
    axis_y = np.stack((-axis_x[:, 1], axis_x[:, 0]), axis=-1)
    direction = np.einsum("ti,ti->t", axis_y, hint)
    axis_y *= np.where(direction < 0, -1, 1)[:, None]
    valid &= (scale > MIN_SCALE) & (np.abs(direction) > MIN_SCALE)
    return Plane(origin, np.stack((axis_x, axis_y), axis=-1), np.where(valid, scale, 1), valid)


def _planes(xy, valid, body_quality):
    seen = valid.all(-1)

    def point(index):
        return xy[:, index]

    shoulders = (point(11) + point(12)) / 2
    pelvis = (point(23) + point(24)) / 2
    anchors = seen[:, :33] & body_quality
    hips_seen = anchors[:, [23, 24]].all(-1)
    up = np.where(hips_seen[:, None], shoulders - pelvis, point(0) - shoulders)
    planes = {
        "signing": _plane(shoulders, point(11) - point(12), up,
                          anchors[:, [11, 12]].all(-1) & (hips_seen | anchors[:, 0])),
    }
    f = OFFSETS["face"]
    eyes = (point(f + 33) + point(f + 263)) / 2
    face_up = eyes - point(f + 1)
    planes["face"] = _plane(eyes, point(f + 263) - point(f + 33), face_up,
                            seen[:, [f + 1, f + 33, f + 263]].all(-1))
    for key, left, right in (("mouth", 291, 61), ("eye_left", 263, 362), ("eye_right", 133, 33)):
        left, right = f + left, f + right
        planes[key] = _plane((point(left) + point(right)) / 2, point(left) - point(right), face_up,
                             seen[:, [left, right]].all(-1) & planes["face"].valid)
    for key in ("hand_left", "hand_right"):
        offset = OFFSETS[key]
        wrist, middle, index, pinky = (offset + i for i in (0, 9, 5, 17))
        planes[key] = _plane(point(wrist), point(middle) - point(wrist), point(index) - point(pinky),
                             seen[:, [wrist, middle, index, pinky]].all(-1))
    return planes


def _temporal_contract(points, count):
    timestamp_us = np.asarray(points["timestamp_us"], dtype=np.int64)
    track = np.asarray(points["segment_id"], dtype=np.int32)
    clock_valid = np.asarray(points.get("time_valid", np.ones(count, dtype=bool)), dtype=bool)
    indices = np.asarray(points.get("frame_index", np.arange(count)), dtype=np.int64)
    step = np.broadcast_to(np.asarray(points.get("frame_step", 1), dtype=np.int64), (count,))
    for name, vector in (("timestamp_us", timestamp_us), ("segment_id", track),
                         ("time_valid", clock_valid), ("frame_index", indices)):
        if vector.shape != (count,):
            raise ValueError(f"Forma inválida para {name}. Se esperaban {count} muestras.")
    elapsed = np.diff(timestamp_us, prepend=timestamp_us[:1])
    good = (elapsed > 0) & (elapsed <= MAX_GAP_US) & clock_valid & (track >= 0)
    good[1:] &= (clock_valid[:-1] & (track[1:] == track[:-1]) & (step[1:] > 0)
                 & (indices[1:] == indices[:-1] + step[1:]))
    sections = np.r_[0, np.flatnonzero(~good[1:]) + 1, count]
    return timestamp_us, good, np.where(good, elapsed / 1e6, 0), sections


def _difference(values, valid, shared, elapsed, *, midpoint=False, bridge=None):
    seconds = elapsed.copy()
    connected = shared.copy()
    if midpoint and len(seconds):
        seconds[1:] = (elapsed[1:] + elapsed[:-1]) / 2
        connected[1:] &= shared[:-1]
    rate = np.zeros_like(values, dtype=np.float32)
    mask = np.zeros_like(valid, dtype=bool)
    shape = (-1,) + (1,) * (values.ndim - 1)
    denominator = np.where(connected[1:], seconds[1:], 1).reshape(shape)
    rate[1:] = np.diff(values, axis=0) / denominator
    mask[1:] = valid[1:] & valid[:-1] & connected[1:].reshape(shape)
    if bridge is not None:
        mask &= bridge
    return np.where(mask, rate, 0), mask


def _intermediate_xy(points, image_valid, shared):
    """Separate positively checked intermediates, known losses and unsampled interiors."""
    n = len(image_valid)
    step = np.broadcast_to(np.asarray(points.get("frame_step", 1), dtype=np.int64), (n,))
    dense = np.asarray(points.get("dense_between_known", np.zeros(n)), dtype=bool)
    usable = np.asarray(points.get("dense_between_xy", np.ones((n, POINT_COUNT))), dtype=bool)
    if dense.shape != (n,) or usable.shape != (n, POINT_COUNT):
        raise ValueError("Las máscaras de continuidad densa no corresponden a [T] y [T,553].")
    endpoints = image_valid.all(-1)
    paired = np.zeros_like(endpoints)
    paired[1:] = endpoints[:-1] & endpoints[1:] & shared[1:, None]
    checked = step == 1
    allowed = checked[:, None] | ~dense[:, None] | usable
    confirmed = paired & (checked[:, None] | (dense[:, None] & usable))
    return allowed, confirmed, paired & (checked | dense)[:, None]


def _world_transition(points, endpoints, shared, confirmed_xy, spaces, save):
    count = len(endpoints)
    adjacent = np.broadcast_to(np.asarray(points.get("frame_step", 1)), (count,)) == 1
    dense = np.zeros(count, dtype=bool)
    supported = adjacent[:, None]
    if "dense_between_world" in points:
        interior = np.asarray(points["dense_between_world"])
        if interior.dtype != np.bool_ or interior.shape != endpoints.shape:
            raise ValueError("La continuidad world requiere una máscara booleana [T,75].")
        if "dense_between_xy" in points:
            dense = np.asarray(points.get("dense_between_known", np.zeros(count)), dtype=bool)
            supported = supported | (dense[:, None] & interior)
    checked = shared & (adjacent | dense)
    verified = np.zeros_like(endpoints)
    verified[1:] = endpoints[:-1] & endpoints[1:]
    verified &= checked[:, None] & confirmed_xy[:, WORLD_SLOTS] & supported
    save("point_transition_world", verified, np.broadcast_to(checked[:, None], verified.shape))
    spaces["point_coordinates"]["point_transition_world"] = {
        "unit": "boolean_indicator", "mask": "point_transition_world_valid", "slots": list(WORLD_SLOTS),
        "meaning": "both endpoints and all processed intermediate frames have usable XY and detector-world XYZ",
        "checked": "adjacent samples, or dense interior with both XY and WORLD bitmaps",
        "derivatives": "verified transitions only; unknown interiors have no velocity, rotation or energy support",
    }
    bridge = confirmed_xy.copy()
    bridge[:, WORLD_SLOTS] = verified
    return bridge


def _frame_bridges(planes, intermediate, intermediate_pose):
    f = OFFSETS["face"]
    face = [f + i for i in (1, 33, 263)]
    anchors = intermediate[:, :33] & intermediate_pose
    signing = anchors[:, [11, 12]].all(-1) & (
        anchors[:, [23, 24]].all(-1) | anchors[:, 0]
    )
    supports = {"signing": signing, "face": intermediate[:, face].all(-1)}
    for name, slots in (("mouth", (61, 291)), ("eye_left", (263, 362)), ("eye_right", (33, 133))):
        supports[name] = intermediate[:, face + [f + index for index in slots]].all(-1)
    for name in ("hand_left", "hand_right"):
        supports[name] = intermediate[:, OFFSETS[name] + np.array([0, 5, 9, 17])].all(-1)
    bridges = {"image": intermediate}
    for name, plane in planes.items():
        handedness = np.linalg.det(plane.basis) > 0
        stable = np.r_[False, handedness[:-1] == handedness[1:]]
        bridges[name] = intermediate & (stable & supports[name])[:, None]
    return bridges


def _with_virtual(xy, valid):
    means = [xy[:, slots].mean(axis=1) for slots in VIRTUAL_POINTS.values()]
    masks = [valid[:, slots].all(axis=1) for slots in VIRTUAL_POINTS.values()]
    return (np.concatenate((xy, np.stack(means, axis=1)), axis=1),
            np.concatenate((valid, np.stack(masks, axis=1)), axis=1))


def _extend_bridge(bridge):
    virtual = [bridge[:, slots].all(-1) for slots in VIRTUAL_POINTS.values()]
    return np.column_stack((bridge, *virtual))


def _edges(xy, valid, endpoints):
    source, target = endpoints.T
    vectors = xy[:, target] - xy[:, source]
    mask = valid[:, target] & valid[:, source]
    distance = _norm(vectors)[..., None]
    return np.concatenate((vectors, distance), axis=-1), np.concatenate((mask, mask.all(-1)[..., None]), axis=-1)


def _relation_features(xy, valid, endpoints, shared, elapsed, headings, bridge):
    offsets, masks = _edges(*_with_virtual(xy, valid), endpoints)
    continuous = _extend_bridge(bridge)[:, endpoints].all(-1)
    speed, speed_valid = _difference(offsets, masks, shared, elapsed, bridge=continuous[..., None])
    alignment = np.zeros(offsets.shape[:2] + (1,), dtype=np.float32)
    mask = np.zeros_like(alignment, dtype=bool)
    selected = ((endpoints[:, 0] >= 511) & (endpoints[:, 0] < 532)
                & (endpoints[:, 1] >= 532) & (endpoints[:, 1] < 553))
    if headings:
        left, right, usable = headings
        alignment[:, selected, 0] = (left * right).sum(-1)[:, None]
        mask[:, selected, 0] = usable[:, None]
    return np.concatenate((offsets, speed, alignment), -1), np.concatenate((masks, speed_valid, mask), -1)


def _pack_window(rates, counts, totals, timestamp_us, elapsed, sections):
    """Integrate right-endpoint observations and clip partial first intervals."""
    shape = (len(timestamp_us), len(WINDOWS_MS), rates.shape[1])
    energy = np.zeros(shape, dtype=np.float32)
    coverage = np.zeros_like(energy)
    integral = np.zeros_like(energy)
    has_support = np.zeros(shape, dtype=bool)
    for start, stop in zip(sections[:-1], sections[1:]):
        if stop - start < 2:
            continue
        time = timestamp_us[start:stop] - timestamp_us[start]
        dt = elapsed[start:stop, None]
        values = rates[start:stop]
        weight = counts[start:stop]
        cumulative = np.cumsum(values * dt, axis=0, dtype=np.float64)
        mass = np.cumsum(weight * dt, axis=0, dtype=np.float64)
        for index, period in enumerate(WINDOWS_MS):
            window = period / 1000
            boundary = np.maximum(time - period * 1000, 0)
            previous = np.searchsorted(time, boundary, side="right") - 1
            partial = (boundary - time[previous])[:, None] / 1e6
            first = np.minimum(previous + 1, len(time) - 1)
            area = np.maximum(0, cumulative - (cumulative[previous] + partial * values[first]))
            common = mass - (mass[previous] + partial * weight[first])
            mask = common > 1e-10
            energy[start:stop, index] = np.divide(area, common, where=mask, out=np.zeros_like(area))
            integral[start:stop, index] = np.where(mask, area, 0)
            coverage[start:stop, index] = np.clip(common / (totals * window), 0, 1)
            has_support[start:stop, index] = mask
    return energy, integral, coverage, has_support


def _world_hand_frame(xyz, valid):
    wrist = xyz[:, 0]
    forward = xyz[:, 9] - wrist
    palm_width = xyz[:, 5] - xyz[:, 17]
    scale = _norm(forward)
    direction = forward / np.maximum(scale, MIN_SCALE)[:, None]
    normal = np.cross(direction, palm_width)
    length = _norm(normal)
    normal /= np.maximum(length, MIN_SCALE)[:, None]
    transverse = np.cross(normal, direction)
    mask = (valid[:, (0, 5, 9, 17)].all(axis=(1, 2)) & (scale > MIN_SCALE)
            & (length > np.maximum(MIN_SCALE, MIN_ANCHOR_SINE * _norm(palm_width))))
    basis = np.stack((direction, transverse, normal), axis=-1)
    return Plane(wrist, basis, np.where(mask, scale, 1), mask)


def _world_pose_frame(xyz, valid, quality):
    seen = valid.all(-1) & quality
    center = xyz[:, [11, 12]].mean(axis=1)
    across = xyz[:, 11] - xyz[:, 12]
    hips = seen[:, [23, 24]].all(-1)
    hint = np.where(hips[:, None], center - xyz[:, [23, 24]].mean(axis=1), xyz[:, 0] - center)
    scale = _norm(across)
    left = across / np.maximum(scale, MIN_SCALE)[:, None]
    perpendicular = np.cross(left, hint)
    length = _norm(perpendicular)
    perpendicular /= np.maximum(length, MIN_SCALE)[:, None]
    up = np.cross(perpendicular, left)
    mask = seen[:, [11, 12]].all(-1) & (hips | seen[:, 0]) & (scale > MIN_SCALE) & (length > MIN_SCALE)
    return Plane(center, np.stack((left, up, perpendicular), axis=-1), np.where(mask, scale, 1), mask)


def _joint_angles(xyz, valid, joints):
    endpoints = np.asarray(list(joints.values()), dtype=np.intp)
    a, b, c = endpoints.T
    before, after = xyz[:, b] - xyz[:, a], xyz[:, c] - xyz[:, b]
    present = valid[:, endpoints].all(axis=(2, 3))
    present &= (_norm(before) > MIN_SCALE) & (_norm(after) > MIN_SCALE)
    angles = np.arctan2(_norm(np.cross(before, after)), np.einsum("tji,tji->tj", before, after))
    return angles, present


def _palm_spin(basis, valid, shared, elapsed):
    """Rotation between observed palm bases, expressed in the earlier palm basis."""
    delta = np.einsum("tji,tjk->tik", basis[:-1], basis[1:])
    skew = .5 * np.stack((delta[:, 2, 1] - delta[:, 1, 2],
                         delta[:, 0, 2] - delta[:, 2, 0],
                         delta[:, 1, 0] - delta[:, 0, 1]), axis=-1)
    sine = _norm(skew)
    cosine = (np.trace(delta, axis1=1, axis2=2) - 1) / 2
    angle = np.arctan2(sine, np.clip(cosine, -1, 1))
    speed_valid = shared[1:] & valid[:-1].all(axis=(1, 2)) & valid[1:].all(axis=(1, 2))
    signed_valid = speed_valid & ((sine > 1e-5) | (cosine >= 0))
    speed = angle / np.where(speed_valid, elapsed[1:], 1)
    # At half a turn the axis sign is undetermined. Near zero use log(R) ≈ skew(R).
    normalizer = np.divide(angle, sine, out=np.ones_like(angle), where=sine > 1e-5)
    velocity = skew * (normalizer / np.where(signed_valid, elapsed[1:], 1))[:, None]
    mask = np.broadcast_to(signed_valid[:, None], velocity.shape)
    return (np.pad(velocity, ((1, 0), (0, 0))), np.pad(mask, ((1, 0), (0, 0))),
            np.r_[0, speed], np.r_[False, speed_valid])


def _write_palm_motion(arrays, spaces, save, shared, elapsed, timestamp_us, sections, intermediate):
    owners = ("hand_left", "hand_right")
    rates, counts = [], []
    for owner in owners:
        source = f"frame_{owner}_world_basis"
        anchors = OFFSETS[owner] + np.array([0, 5, 9, 17])
        continuous = shared & intermediate[:, anchors].all(-1)
        velocity, observed, speed, speed_valid = _palm_spin(
            arrays[source], arrays[f"{source}_valid"], continuous, elapsed,
        )
        save(f"{owner}_palm_angular_velocity", velocity, observed)
        save(f"{owner}_palm_turn_speed", speed, speed_valid)
        rates.append(np.where(speed_valid, speed**2, 0))
        counts.append(speed_valid)
    output = _pack_window(np.column_stack(rates), np.column_stack(counts), np.ones(len(owners)),
                          timestamp_us, elapsed, sections)
    for key, value in zip(("palm_energy", "palm_energy_integral", "palm_energy_coverage", "palm_energy_valid"), output):
        arrays[key] = value
    spaces["palm_motion"] = {
        "sources": [f"frame_{owner}_world_basis" for owner in owners],
        "series": list(owners), "windows_ms": list(WINDOWS_MS), "velocity_unit": "rad/s",
        "energy_unit": "rad²/s²", "integral_unit": "rad²/s",
        "velocity_axes": ["earlier_forward", "earlier_transverse", "earlier_normal"],
        "assumption": "orientation estimated independently from each hand's world landmarks",
        "minimum_between_anchor_axes_sine": MIN_ANCHOR_SINE,
        "signed_velocity_at_half_turn": "unavailable", "inter_region": False,
    }


def _write_kinematics(arrays, spaces, save, shared, elapsed, timestamp_us, sections, intermediate):
    hand = {
        "thumb_mcp": (1, 2, 3), "thumb_ip": (2, 3, 4),
        **{f"{finger}_{joint}": chain for finger, start in zip(("index", "middle", "ring", "pinky"), (5, 9, 13, 17))
           for joint, chain in (("mcp", (0, start, start + 1)), ("pip", (start, start + 1, start + 2)),
                                ("dip", (start + 1, start + 2, start + 3)))},
    }
    pose = {"elbow_left": (11, 13, 15), "elbow_right": (12, 14, 16),
            "arm_vs_trunk_left": (23, 11, 13), "arm_vs_trunk_right": (24, 12, 14),
            "knee_left": (23, 25, 27), "knee_right": (24, 26, 28)}
    channels, rates, counts, totals = {}, [], [], []
    for owner, raw, joints in (("pose", "pose_world_xyz", pose),
                              ("hand_left", "hand_left_world_xyz", hand),
                              ("hand_right", "hand_right_world_xyz", hand)):
        mask_name = "pose_world_xyz_valid" if owner == "pose" else f"{raw}_valid"
        name = f"joint_{owner}"
        angle, valid = _joint_angles(arrays[raw], arrays[mask_name], joints)
        anchors = OFFSETS[owner] + np.asarray(list(joints.values()))
        velocity, vmask = _difference(angle, valid, shared, elapsed,
                                      bridge=intermediate[:, anchors].all(-1))
        save(name, angle, valid)
        save(f"{name}_velocity", velocity, vmask)
        channels[name] = {"source": raw, "channels": list(joints), "triplets": list(joints.values()),
                          "unit": "rad", "velocity_unit": "rad/s", "straight_angle": 0,
                          "orientation": "unsigned; finger MCP uses wrist as proximal anchor"}
        rates.append(np.where(vmask, velocity**2, 0).sum(-1))
        counts.append(vmask.sum(-1))
        totals.append(len(joints))
    output = _pack_window(np.column_stack(rates), np.column_stack(counts), np.asarray(totals),
                          timestamp_us, elapsed, sections)
    for name, value in zip(("angular_energy", "angular_energy_integral", "angular_energy_coverage",
                            "angular_energy_valid"), output):
        arrays[name] = value
    spaces["kinematics"] = channels
    spaces["angular_energy"] = {"windows_ms": list(WINDOWS_MS), "series": list(channels),
                                "unit": "rad²/s²", "integral_unit": "rad²/s",
                                "mean": "integral / observed joint seconds",
                                "coverage": "observed joint seconds / nominal window joint seconds"}


def _features(xy, seen, planes, bridges):
    channels, values, masks, continuity = [], [], [], []

    def add(name, value, valid, slots=(), frames=("image",)):
        channels.append(name)
        values.append(value)
        masks.append(valid & np.isfinite(value))
        supports = [bridges[frame][:, slots].all(-1) if slots else bridges[frame].any(-1) for frame in frames]
        continuity.append(np.logical_and.reduce(supports))

    def distance(name, frame_name, a, b):
        frame = planes[frame_name]
        add(name, _norm(xy[:, b] - xy[:, a]) / frame.scale, frame.valid & seen[:, a] & seen[:, b],
            (a, b), (frame_name,))

    def angle(name, a, joint, b):
        u, v = xy[:, a] - xy[:, joint], xy[:, b] - xy[:, joint]
        length = _norm(u) * _norm(v)
        cosine = (u * v).sum(-1) / np.maximum(length, MIN_SCALE)
        add(name, np.pi - np.arccos(np.clip(cosine, -1, 1)),
            seen[:, [a, joint, b]].all(-1) & (length > MIN_SCALE), (a, joint, b))

    f = OFFSETS["face"]
    for name, a, b in (("mouth_opening", 13, 14), ("mouth_width", 61, 291),
                       ("jaw_opening_proxy", 13, 152), ("cheek_width", 50, 280)):
        distance(name, "face", f + a, f + b)
    mouth_width = _norm(xy[:, f + 291] - xy[:, f + 61])
    mouth_height = _norm(xy[:, f + 13] - xy[:, f + 14])
    add("mouth_roundness_ratio_projected", mouth_height / np.maximum(mouth_width, MIN_SCALE),
        seen[:, [f + 13, f + 14, f + 61, f + 291]].all(-1) & (mouth_width > MIN_SCALE),
        (f + 13, f + 14, f + 61, f + 291))
    for side, iris, upper, lower, brow, corners in (
        ("left", 473, 386, 374, 334, (263, 362)),
        ("right", 468, 159, 145, 105, (133, 33)),
    ):
        eye_name = f"eye_{side}"
        eye = planes[eye_name]
        distance(f"eye_aperture_{side}", eye_name, f + upper, f + lower)
        distance(f"brow_eye_separation_{side}", "face", f + brow, f + upper)
        center = xy[:, f + iris] - eye.origin
        iris_local = np.einsum("ti,tij->tj", center, eye.basis) / eye.scale[:, None]
        for axis, component in enumerate(("x", "y")):
            add(f"iris_offset_{side}_{component}", iris_local[:, axis], eye.valid & seen[:, f + iris],
                (f + iris,), (eye_name,))
        distance(f"eye_width_{side}", "face", f + corners[0], f + corners[1])

        start = OFFSETS[f"hand_{side}"]
        palm = f"hand_{side}"
        for digit, first in (("thumb", 1), ("index", 5), ("middle", 9), ("ring", 13), ("pinky", 17)):
            angle(f"finger_flexion_{side}_{digit}_joint_1", start + first, start + first + 1, start + first + 2)
            angle(f"finger_flexion_{side}_{digit}_joint_2", start + first + 1, start + first + 2, start + first + 3)
            if digit != "thumb":
                distance(f"thumb_opposition_{side}_{digit}", palm, start + 4, start + first + 3)
        distance(f"hand_opening_{side}", palm, start + 4, start + 20)
        pointing = xy[:, start + 8] - xy[:, start + 5]
        pointing_norm = _norm(pointing)
        pointing_valid = seen[:, [start + 5, start + 8]].all(-1) & (pointing_norm > MIN_SCALE)
        for axis, component in enumerate(("x", "y")):
            add(f"index_direction_image_{side}_{component}", pointing[:, axis] / np.maximum(pointing_norm, MIN_SCALE),
                pointing_valid, (start + 5, start + 8))
    for name, plane in planes.items():
        add(f"orientation_image_{name}_x", plane.basis[:, 0, 0], plane.valid, frames=(name,))
        add(f"orientation_image_{name}_y", plane.basis[:, 1, 0], plane.valid, frames=(name,))
        add(f"scale_image_pixels_{name}", plane.scale, plane.valid, frames=(name,))
    body, head = planes["signing"], planes["face"]
    add("projected_head_rotation_relative_to_body_cos",
        (body.basis[:, :, 0] * head.basis[:, :, 0]).sum(-1), body.valid & head.valid, frames=("signing", "face"))
    add("projected_head_rotation_relative_to_body_sin",
        (body.basis[:, :, 1] * head.basis[:, :, 0]).sum(-1), body.valid & head.valid, frames=("signing", "face"))
    left, right = planes["hand_left"], planes["hand_right"]
    hand_frames = ("hand_left", "hand_right")
    add("palms_forward_alignment_projected_cos", (left.basis[:, :, 0] * right.basis[:, :, 0]).sum(-1),
        left.valid & right.valid, frames=hand_frames)
    left_axis = left.basis[:, :, 0]
    right_axis = right.basis[:, :, 0]
    add("palms_forward_alignment_projected_sin",
        left_axis[:, 0] * right_axis[:, 1] - left_axis[:, 1] * right_axis[:, 0], left.valid & right.valid, frames=hand_frames)
    return channels, np.column_stack(values), np.column_stack(masks), np.column_stack(continuity)


def _deformation_frame(region, owner):
    if region == "mouth" or region.startswith("lip_"):
        return "mouth"
    if region.startswith(("eye_", "eyelid_", "iris_")):
        return f"eye_{region.split('_')[-1]}"
    return "signing" if owner == "pose" else owner


def _write_world(points, spaces, usable, save, save_plane, shared, elapsed, count, confirmed_xy, body_quality):
    pose = np.asarray(points.get("pose_world_xyz", np.zeros((count, 33, 3))), dtype=np.float32)
    pose_seen = np.asarray(points.get("pose_world_valid", np.zeros_like(pose, dtype=bool)), dtype=bool)
    hand = np.asarray(points.get("hand_world_xyz", np.zeros((count, 2, 21, 3))), dtype=np.float32)
    hand_seen = np.asarray(points.get("hand_world_valid", np.zeros_like(hand, dtype=bool)), dtype=bool)
    if pose.shape != (count, 33, 3) or hand.shape != (count, 2, 21, 3):
        raise ValueError("Forma inválida para coordenadas world de pose o manos.")
    if pose_seen.shape != pose.shape or hand_seen.shape != hand.shape:
        raise ValueError("Las máscaras world deben tener la misma forma que sus coordenadas.")
    pose_seen = pose_seen & np.isfinite(pose) & usable[:, :33, None]
    hand_seen = hand_seen & np.isfinite(hand) & usable[:, OFFSETS["hand_left"]:, None].reshape(count, 2, 21, 1)
    endpoints = np.concatenate((pose_seen.all(-1), hand_seen.all(-1).reshape(count, 42)), axis=1)
    bridge_world = _world_transition(points, endpoints, shared, confirmed_xy, spaces, save)
    save("pose_world_xyz", pose, pose_seen)
    pose = np.where(pose_seen, pose, 0)
    body = _world_pose_frame(pose, pose_seen, body_quality)
    save_plane("pose_world", body, "detector_estimated_meter", ["anatomical_left", "up", "left_cross_up"])
    save("pose_world_local_xyz", *body.apply(pose, pose_seen))
    spaces["world"] = {
        "pose_world_xyz": {"unit": "estimated_meters", "origin": "hip_midpoint",
                           "inter_region": False},
        "pose_world_local_xyz": {"unit": "world_shoulder_width", "frame": "pose_world",
                                 "origin": "shoulder_midpoint", "inter_region": False},
    }
    for index, name in enumerate(("hand_left", "hand_right")):
        start = OFFSETS[name]
        seen = hand_seen[:, index]
        raw = np.where(seen, hand[:, index], 0)
        plane = _world_hand_frame(raw, seen)
        save(f"{name}_world_xyz", raw, seen)
        frame = f"{name}_world"
        save_plane(frame, plane, "detector_estimated_meter", ["forward", "transverse_toward_index", "normal"])
        xyz, mask = plane.apply(raw, seen)
        xyz = np.where(mask, xyz, 0)
        save(f"{name}_local_xyz", xyz, mask)
        bridge = bridge_world[:, start:start + 21]
        continuous = shared & bridge[:, [0, 5, 9, 17]].all(-1)
        save(f"{name}_local_xyz_velocity", *_difference(xyz, mask, continuous, elapsed, bridge=bridge[..., None]))
        spaces["world"][f"{name}_local_xyz"] = {"frame": frame, "unit": "wrist_middle_mcp_length",
                                                "origin": "wrist", "inter_region": False}
    return bridge_world


def _write_face_extras(points, spaces, native, valid, face, face_xy, aspect, usable, save):
    count = len(native)
    face_slots = slice(OFFSETS["face"], OFFSETS["hand_left"])
    blendshapes = np.asarray(points.get("face_blendshapes", np.zeros((count, 52))), dtype=np.float32)
    observed = np.asarray(points.get("face_blendshapes_valid", np.zeros_like(blendshapes, dtype=bool)), dtype=bool)
    if blendshapes.shape != (count, 52) or observed.shape != blendshapes.shape:
        raise ValueError("Los coeficientes faciales requieren forma [T,52] y una máscara compatible.")
    face_available = usable[:, face_slots].any(-1)
    save("face_blendshapes", blendshapes, observed & np.isfinite(blendshapes) & face_available[:, None])

    roi = np.asarray(points.get("roi_xyxy", np.zeros((count, 4))), dtype=np.float32)
    if roi.shape != (count, 4):
        raise ValueError("roi_xyxy requiere forma [T,4].")
    roi_width = (roi[:, 2] - roi[:, 0]) * aspect
    roi_valid = np.isfinite(roi_width) & (roi_width > 0)
    f = OFFSETS["face"]
    nose_z = np.where(valid[:, f + 1, 2], native[:, f + 1, 2], 0)
    z = np.where(valid[:, face_slots, 2], native[:, face_slots, 2], 0)
    apparent_depth = (z - nose_z[:, None]) * np.where(roi_valid, roi_width, 0)[:, None] / face.scale[:, None]
    z_mask = (valid[:, face_slots, 2] & valid[:, f + 1, 2, None] & face.valid[:, None] & roi_valid[:, None])
    xy, xy_mask = face_xy
    save("face_local_xy_depth_proxy",
         np.concatenate((xy[:, face_slots], apparent_depth[..., None]), axis=-1),
         np.concatenate((xy_mask[:, face_slots], z_mask[..., None]), axis=-1))
    spaces["face_extras"] = {
        "face_blendshapes": {"channel_count": 52, "names": list(BLENDSHAPES),
                            "mask": "face_blendshapes_valid"},
        "face_local_xy_depth_proxy": {
            "frame_xy": "face", "depth_anchor_slot": f + 1,
            "depth_unit": "detector_relative_depth_rescaled_by_roi_width_and_facial_scale",
            "depth_metric": False, "inter_region": False,
        },
    }


def _write_expression_motion(arrays, spaces, save, shared, elapsed, timestamp_us, sections, frame_step):
    scores = arrays["face_blendshapes"]
    usable = arrays["face_blendshapes_valid"] & (scores >= 0) & (scores <= 1)
    # XY bridge masks do not tell us whether the coefficients were present inside a stride.
    velocity, known = _difference(scores, usable, shared & (frame_step == 1), elapsed)
    save("face_blendshape_velocity", velocity, known)
    output = _pack_window(np.square(velocity, dtype=np.float64), known.astype(np.float64),
                          np.ones(scores.shape[1], dtype=np.float64), timestamp_us, elapsed, sections)
    for suffix, value in zip(("", "_integral", "_coverage", "_valid"), output):
        arrays[f"face_blendshape_energy{suffix}"] = value
    spaces["face_expression_motion"] = {
        "version": "lsa-face-expression-motion/1",
        "channels": list(BLENDSHAPES), "windows_ms": list(WINDOWS_MS),
        "velocity": "face_blendshape_velocity", "velocity_unit": "detector_score_per_second",
        "energy": "face_blendshape_energy", "energy_unit": "detector_score_squared_per_second_squared",
        "integral_unit": "detector_score_squared_per_second",
        "axes": ["time", "window", "blendshape"],
        "support": "same continuous segment, consecutive source frames, in-range scores at both endpoints",
        "energy_support": "integral over observed intervals; mean divided by observed seconds",
        "coverage": "observed seconds / nominal window seconds",
        "boundary": "[t-window,t); complete or clipped intervals, causal without interpolation",
    }


def _write_relations(spaces, image, image_valid, signing, signing_valid, planes, save, shared, elapsed, bridges):
    edges = relationship_edges()
    endpoints = np.array([(e["source"], e["target"]) for e in edges])
    left, right = planes["hand_left"], planes["hand_right"]
    headings = left.basis[:, :, 0], right.basis[:, :, 0], left.valid & right.valid
    body = _relation_features(signing, signing_valid, endpoints, shared, elapsed, headings, bridges["signing"])
    projected = _relation_features(image, image_valid, endpoints, shared, elapsed, headings, bridges["image"])
    save("relations", *body)
    save("relation_image", *projected)
    spaces["relations"] = {
        "array": "relations", "image_array": "relation_image", "edges": edges,
        "virtual_points": topology()["virtual_points"],
        "channels": ["dx", "dy", "distance", "relative_vx", "relative_vy", "distance_rate",
                     "palm_forward_alignment_projected_cos"],
        "relation_direction": "target_minus_source", "frame": "signing",
        "absolute_distance_is_contact": False,
    }
    expanded, expanded_valid = _with_virtual(signing, signing_valid)
    left_wrist, right_wrist, mouth = 511, 532, POINT_COUNT + 3
    hands_center = (expanded[:, left_wrist] + expanded[:, right_wrist]) / 2
    arrangement = np.concatenate((expanded[:, right_wrist] - expanded[:, left_wrist],
                                  expanded[:, mouth] - hands_center), axis=-1)
    both_and_mouth = expanded_valid[:, [left_wrist, right_wrist, mouth]].all(1)
    save("relation_hands_mouth", arrangement, np.tile(both_and_mouth, (1, 2)))
    spaces["relations"]["joint"] = {
        "array": "relation_hands_mouth", "participants": [left_wrist, right_wrist, mouth],
        "channels": ["right_minus_left_x", "right_minus_left_y", "mouth_minus_hands_center_x",
                     "mouth_minus_hands_center_y"],
    }


def bipartite_relations(points_xy, mask, source_ids, target_ids):
    """Materialize one directed bipartite view from already co-registered XY."""
    source = np.asarray(source_ids, dtype=np.intp)
    target = np.asarray(target_ids, dtype=np.intp)
    endpoints = np.array([(a, b) for a in source for b in target], dtype=np.intp).reshape(-1, 2)
    values, valid = _edges(np.asarray(points_xy), np.asarray(mask), endpoints)
    shape = (len(points_xy), len(source), len(target), 3)
    return np.where(valid, values, 0).reshape(shape), valid.reshape(shape)


def _write_regions(arrays, spaces, image, image_valid, local, velocity, velocity_valid, save,
                   elapsed, shared, timestamp_us, sections, bridges):
    rates, counts, totals, names, energy_details = [], [], [], [], []
    second_moments, moment_masks, motion_names = [], [], []

    def energy(name, per_item, valid, frame, unit):
        names.append(name)
        rates.append(np.where(valid, per_item, 0).sum(axis=1, dtype=np.float64))
        counts.append(valid.sum(axis=1, dtype=np.float64))
        totals.append(per_item.shape[1])
        energy_details.append({"frame": frame, "mean_unit": unit, "possible_per_sample": per_item.shape[1]})

    def movement_energy(name, vectors, valid, frame):
        mask = valid.all(-1)
        energy(name, (vectors * vectors).sum(-1), mask, frame, "frame_scale_squared_per_second_squared")
        clean = np.where(mask[..., None], vectors, 0)
        count = mask.sum(-1)
        moment = np.einsum("tpi,tpj->tij", clean, clean)
        second_moments.append(moment / np.maximum(count, 1)[:, None, None])
        moment_masks.append(np.broadcast_to((count > 0)[:, None, None], moment.shape))
        motion_names.append(name)

    layout = topology()
    support = []
    for name, slots in layout["regions"].items():
        frame = _deformation_frame(name, layout["owners"][name])
        coordinates, mask = local[frame]
        values = coordinates[:, slots]
        present = mask[:, slots]
        array = f"region_{name}"
        save(array, values, present)
        save(f"{array}_image", image[:, slots], image_valid[:, slots])
        bridge = bridges[frame]
        local_velocity, local_valid = _difference(values, present, shared, elapsed, bridge=bridge[:, slots, None])
        save(f"{array}_velocity", local_velocity, local_valid)
        support.append(np.column_stack((image_valid[:, slots].all(-1).sum(-1),
                                        present.all(-1).sum(-1), local_valid.all(-1).sum(-1))))
        spaces["regions"][name] = {"slots": slots, "frame": frame, "array": array,
                                   "image_array": f"{array}_image", "velocity": f"{array}_velocity"}
        endpoints = np.asarray(layout["edges"][name])
        if len(endpoints):
            structure, structure_mask = _edges(coordinates, mask, endpoints)
            observed = structure_mask[..., 2]
            interval_observed = np.zeros_like(observed)
            interval_observed[1:] = observed[1:] & observed[:-1] & bridge[1:, endpoints].all(-1)
            edge_energy = np.square(structure[..., 2])
            energy(f"structure_{name}", edge_energy, interval_observed, frame, "frame_scale_squared")
            save(f"{array}_structure_energy", np.where(observed, edge_energy, 0).sum(axis=1), observed.any(axis=1))
        movement_energy(f"movement_{name}", velocity[:, slots], velocity_valid[:, slots], "signing")
        if frame != "signing":
            movement_energy(f"deformation_{name}", local_velocity, local_valid, frame)

    kinds = [e["kind"] for e in relationship_edges()]
    for kind in dict.fromkeys(kinds):
        selected = np.asarray([k == kind for k in kinds])
        movement_energy(f"relation_{kind}", arrays["relations"][:, selected, 3:5],
                        arrays["relations_valid"][:, selected, 3:5], "signing")

    save("motion_second_moment", np.stack(second_moments, axis=1), np.stack(moment_masks, axis=1))
    spaces["motion_second_moment"] = {"series": motion_names, "axes": ["time", "series", "x_or_y", "x_or_y"],
                                       "windowed": False}
    arrays["region_support"] = np.stack(support, axis=1).astype(np.int16)
    spaces["region_support"] = {"regions": list(layout["regions"]),
                                "point_count": [len(slots) for slots in layout["regions"].values()],
                                "channels": ["source_xy", "local_xy", "local_velocity_xy"],
                                "unit": "landmarks",
                                "semantics": "counts of usable coordinates, not calibrated visibility"}
    output = _pack_window(np.column_stack(rates), np.column_stack(counts), np.asarray(totals),
                          timestamp_us, elapsed, sections)
    for name, value in zip(("energy", "energy_integral", "energy_coverage", "energy_valid"), output):
        arrays[name] = value
    spaces["energy"] = {"windows_ms": list(WINDOWS_MS), "series": names,
                        "series_details": energy_details,
                        "axes": ["time", "window", "series"], "weighting": "uniform_when_observed",
                        "mean": "integral / observed point-or-edge seconds",
                        "coverage": "observed / nominal window point-or-edge seconds",
                        "boundary": "[t-window,t); right-endpoint for complete and partial intervals"}


def _valid_runs(known, shared):
    joined = known[1:] & known[:-1] & shared[1:]
    begins = np.flatnonzero(known & np.r_[True, ~joined][:len(known)])
    ends = np.flatnonzero(known & np.r_[~joined, True][:len(known)]) + 1
    return zip(begins, ends)


def _lagged_covariance(timestamp_us, source, target, known, shared):
    """Compute signed vector covariance using causal matching in contiguous runs."""
    shape = (len(timestamp_us), len(WINDOWS_MS), len(RETARDS_MS))
    covariance = np.zeros(shape + (2, 2), dtype=np.float32)
    support = np.zeros(shape, dtype=np.int32)
    for start, stop in _valid_runs(known, shared):
        if stop - start < 2:
            continue
        time = timestamp_us[start:stop] - timestamp_us[start]
        destination = target[start:stop]
        rows = np.arange(len(time))
        for lag_index, lag in enumerate(RETARDS_MS):
            query = time - lag * 1000
            upper = np.minimum(np.searchsorted(time, query), rows)
            lower = np.maximum(upper - 1, 0)
            matched = np.where(query - time[lower] <= time[upper] - query, lower, upper)
            close = (query >= time[0]) & (np.abs(time[matched] - query) <= RETARD_TOLERANCE_MS * 1000)
            origin = source[start:stop][matched]
            product = np.einsum("ti,tj->tij", origin, destination)
            statistics = np.column_stack((close, origin, destination, product.reshape(-1, 4)))
            statistics = np.where(close[:, None], statistics, 0)
            cumulative = np.vstack((np.zeros((1, statistics.shape[1])),
                                     np.cumsum(statistics, axis=0, dtype=np.float64)))
            for window_index, window in enumerate(WINDOWS_MS):
                beginning = np.searchsorted(time[matched], time - window * 1000, side="left")
                beginning = np.minimum(beginning, rows + 1)
                sums = cumulative[rows + 1] - cumulative[beginning]
                count = sums[:, :1]
                means = sums[:, 1:] / np.maximum(count, 1)
                centered = means[:, 4:].reshape(-1, 2, 2) - np.einsum("ti,tj->tij", means[:, :2], means[:, 2:4])
                covariance[start:stop, window_index, lag_index] = np.where(count[:, :, None] >= 2, centered, 0)
                support[start:stop, window_index, lag_index] = count[:, 0]
    return covariance, support


def _write_coordination(arrays, spaces, signing, signing_valid, timestamp_us, shared, elapsed, save, bridge):
    positions, position_masks = _with_virtual(signing, signing_valid)
    velocities, masks = _difference(positions, position_masks, shared, elapsed, bridge=_extend_bridge(bridge)[..., None])
    canonical_pairs = [
        ("left_to_right", 511, 532), ("right_to_left", 532, 511),
        ("left_to_mouth", 511, POINT_COUNT + 3), ("mouth_to_left", POINT_COUNT + 3, 511),
        ("right_to_mouth", 532, POINT_COUNT + 3), ("mouth_to_right", POINT_COUNT + 3, 532),
        ("left_to_head", 511, POINT_COUNT + 2), ("head_to_left", POINT_COUNT + 2, 511),
        ("right_to_head", 532, POINT_COUNT + 2), ("head_to_right", POINT_COUNT + 2, 532),
    ]
    covariances, supports = [], []
    for name, source, target in canonical_pairs:
        known = masks[:, [source, target]].all(axis=(1, 2))
        covariance, support = _lagged_covariance(timestamp_us, velocities[:, source], velocities[:, target],
                                                known, shared)
        covariances.append(covariance)
        supports.append(support)
    samples = np.stack(supports, axis=2)
    values = np.stack(covariances, axis=2)
    save("lagged_covariance", values, np.broadcast_to((samples >= 2)[..., None, None], values.shape))
    arrays["lagged_covariance_support"] = samples
    spaces["lagged_covariance"] = {
        "pairs": [{"id": name, "source": a, "target": b} for name, a, b in canonical_pairs],
        "axes": ["time", "window", "pair", "lag", "source_xy", "target_xy"],
        "windows_ms": list(WINDOWS_MS), "lags_ms": list(RETARDS_MS),
        "match_tolerance_ms": RETARD_TOLERANCE_MS, "tie_break": "earlier",
        "unit": "shoulder_width_squared_per_second_squared",
        "support": "consecutive jointly observed samples; source and destination both in window; zero for an empty window",
        "estimator": "population covariance of right-endpoint signed velocities over matched timestamps",
    }


def convert(points):
    """Build tensor arrays and the JSON-serializable space descriptor."""
    native = np.asarray(points["native_xyz"], dtype=np.float32)
    n = len(native)
    valid = np.asarray(points["native_valid"], dtype=bool)
    usable = np.asarray(points["point_usable"], dtype=bool)
    size = np.asarray(points["image_size"], dtype=np.float32)
    if native.shape != (n, POINT_COUNT, 3) or valid.shape != native.shape:
        raise ValueError("native_xyz y native_valid requieren forma [T,553,3].")
    if usable.shape != (n, POINT_COUNT) or size.shape != (n, 2):
        raise ValueError("point_usable requiere forma [T,553] e image_size requiere [T,2].")
    valid = valid & usable[..., None] & np.isfinite(native)
    timestamp_us, shared, elapsed, sections = _temporal_contract(points, n)
    arrays = {"timestamp_us": timestamp_us, "good_transition": shared, "delta_seconds": elapsed}
    for name, default in (("frame_index", np.arange(n, dtype=np.int64)), ("segment_id", np.zeros(n, dtype=np.int32)),
                          ("time_valid", np.ones(n, dtype=bool)), ("pts", np.zeros(n, dtype=np.int64)),
                          ("pts_valid", np.zeros(n, dtype=bool)), ("time_base_num", np.zeros(n, dtype=np.int64)),
                          ("time_base_den", np.zeros(n, dtype=np.int64))):
        vector = np.asarray(points.get(name, default), dtype=default.dtype)
        if vector.shape != (n,):
            raise ValueError(f"{name} requiere forma [T].")
        arrays[name] = vector
    spaces = {"version": SPACE_VERSION, "topology": topology(),
              "missing_value": 0, "temporal_arrays": [],
              "transition": {"max_interval_us": MAX_GAP_US, "frame_step": "declared; defaults to 1",
                             "support": "retained endpoints, excluding known intermediate XY loss",
                             "intermediate_status": "point_transition_xy with validity distinguishes checked from unknown",
                             "unchecked_intermediates": "endpoint secants, not uninterrupted observations"},
              "frames": {}, "regions": {}}
    spaces["clock"] = {"time": "timestamp_us", "unit": "microsecond", "time_mask": "time_valid",
                       "source_frame": "frame_index", "segment": "segment_id", "source_pts": "pts",
                       "pts_mask": "pts_valid", "time_base": ["time_base_num", "time_base_den"]}

    def save(name, values, mask):
        arrays[name] = np.where(mask, values, 0).astype(np.float32)
        arrays[f"{name}_valid"] = mask

    def save_plane(name, plane, unit, axes):
        prefix = f"frame_{name}"
        dimension = plane.origin.shape[-1]
        save(f"{prefix}_origin", plane.origin, np.broadcast_to(plane.valid[:, None], (n, dimension)))
        save(f"{prefix}_basis", plane.basis, np.broadcast_to(plane.valid[:, None, None], (n, dimension, dimension)))
        save(f"{prefix}_scale", plane.scale, plane.valid)
        spaces["frames"][name] = {"origin": f"{prefix}_origin", "basis": f"{prefix}_basis",
                                  "scale": f"{prefix}_scale", "unit": unit, "axes": axes,
                                  "inverse": "local * scale @ basis.T + origin"}

    size_valid = np.isfinite(size).all(-1) & (size > 0).all(-1)
    size = np.where(size_valid[:, None], size, 1)
    image_valid = valid[:, :, :2] & size_valid[:, None, None]
    intermediate, confirmed, checked = _intermediate_xy(points, image_valid, shared)
    save("point_transition_xy", confirmed, checked)
    native_xy = np.where(image_valid, native[..., :2], 0)
    numerator = np.asarray(points.get("sample_aspect_num", np.ones(n)), dtype=np.float32)
    denominator = np.asarray(points.get("sample_aspect_den", np.ones(n)), dtype=np.float32)
    if numerator.shape != (n,) or denominator.shape != (n,):
        raise ValueError("Los cocientes de aspecto de píxel requieren forma [T].")
    sar_valid = (numerator > 0) & (denominator > 0) & np.isfinite(numerator) & np.isfinite(denominator)
    aspect = np.divide(numerator, denominator, out=np.ones(n, dtype=np.float32), where=sar_valid)
    display_size = size * np.column_stack((aspect, np.ones(n, dtype=np.float32)))
    xy = native_xy * display_size[:, None, :]
    image = xy / display_size[:, None, :1]
    spaces["image_geometry"] = {
        "source_size": "image_size", "sample_aspect": ["sample_aspect_num", "sample_aspect_den"],
        "raster_to_display": "[x * sample_aspect_ratio, y]", "display_to_raster": "[x / sample_aspect_ratio, y]",
        "default_sample_aspect_ratio": 1,
    }
    save("point_source_pixels", native_xy * size[:, None, :], image_valid)
    save("point_image_xy", image, image_valid)
    arrays["point_image_valid"] = arrays.pop("point_image_xy_valid")
    save("point_native_z", native[..., 2], valid[..., 2])
    scores = np.asarray(points.get("scores", np.zeros_like(usable, dtype=np.float32)), dtype=np.float32)
    score_seen = np.asarray(points.get("score_valid", np.zeros_like(usable)), dtype=bool)
    if scores.shape != usable.shape or score_seen.shape != usable.shape:
        raise ValueError("scores y score_valid requieren forma [T,553].")
    save("point_native_score", scores, score_seen & usable & np.isfinite(scores))
    body_quality = np.ones((n, 33), dtype=bool)
    for field in ("pose_visibility", "pose_presence"):
        quality = np.asarray(points.get(field, np.zeros((n, 33))), dtype=np.float32)
        reported = np.asarray(points.get(f"{field}_valid", np.zeros((n, 33))), dtype=bool)
        if quality.shape != (n, 33) or reported.shape != quality.shape:
            raise ValueError(f"{field} y su máscara requieren forma [T,33].")
        known = reported & np.isfinite(quality) & (quality >= 0) & (quality <= 1)
        save(field, quality, known)
        body_quality &= ~known | (quality >= MIN_ANCHOR_CONFIDENCE)
    planes = _planes(xy, image_valid, body_quality)
    intermediate_pose = np.asarray(points.get("dense_between_pose_anchor", np.ones((n, 33))), dtype=bool)
    if intermediate_pose.shape != (n, 33):
        raise ValueError("El soporte intermedio de anclas requiere forma [T,33].")
    bridges = _frame_bridges(planes, intermediate, intermediate_pose)
    signing, signing_valid = planes["signing"].apply(xy, image_valid)
    signing = np.where(signing_valid, signing, 0)
    save("point_signing_xy", signing, signing_valid)
    arrays["point_signing_valid"] = arrays.pop("point_signing_xy_valid")
    vel, vel_valid = _difference(signing, signing_valid, shared, elapsed, bridge=bridges["signing"][..., None])
    save("point_signing_velocity", vel, vel_valid)
    save("point_signing_acceleration", *_difference(vel, vel_valid, shared, elapsed, midpoint=True))
    save("point_image_velocity", *_difference(image, image_valid, shared, elapsed, bridge=intermediate[..., None]))

    for name, plane in planes.items():
        axes = ["forward", "transverse_toward_index"] if name.startswith("hand_") else ["anatomical_left", "up"]
        save_plane(name, plane, "display_pixel", axes)
    spaces["point_coordinates"] = {
        "point_source_pixels": {"unit": "source_raster_pixel", "axes": ["image_right", "image_down"],
                                "mask": "point_source_pixels_valid"},
        "point_image_xy": {"unit": "display_width", "axes": ["image_right", "image_down"],
                           "mask": "point_image_valid"},
        "point_signing_xy": {"unit": "shoulder_width", "axes": ["anatomical_left", "up"],
                             "frame": "signing", "mask": "point_signing_valid"},
        "point_native_z": {"unit": "detector_native_depth", "origins": "separate_by_component",
                           "mask": "point_native_z_valid"},
        "point_transition_xy": {"unit": "boolean_indicator", "mask": "point_transition_xy_valid",
                                "meaning": "both endpoints and every decoded intermediate XY usable; masked if unchecked"},
    }
    spaces["frames"]["signing"]["anchor_quality"] = {
        "minimum_reported_pose_visibility": MIN_ANCHOR_CONFIDENCE,
        "minimum_reported_pose_presence": MIN_ANCHOR_CONFIDENCE,
        "unreported": "keep XY anchor when otherwise valid", "exclude_basis_reflection_from_derivatives": True,
    }

    local = {}
    for name, plane in planes.items():
        if name == "signing":
            local[name] = signing, signing_valid
        else:
            coordinates, mask = plane.apply(xy, image_valid)
            local[name] = np.where(mask, coordinates, 0), mask

    _write_face_extras(points, spaces, native, valid, planes["face"], local["face"], aspect, usable, save)
    _write_expression_motion(arrays, spaces, save, shared, elapsed, timestamp_us, sections,
                             np.asarray(points.get("frame_step", 1), dtype=np.int64))
    world_bridge = _write_world(points, spaces, usable, save, save_plane, shared, elapsed, n, confirmed, body_quality)
    _write_relations(spaces, image, image_valid, signing, signing_valid, planes, save, shared, elapsed, bridges)
    _write_regions(arrays, spaces, image, image_valid, local, vel, vel_valid, save, elapsed, shared,
                   timestamp_us, sections, bridges)
    _write_kinematics(arrays, spaces, save, shared, elapsed, timestamp_us, sections, world_bridge)
    _write_palm_motion(arrays, spaces, save, shared, elapsed, timestamp_us, sections, world_bridge)
    descriptor_names, descriptors, descriptor_masks, descriptor_bridges = _features(xy, image_valid.all(-1), planes, bridges)
    save("descriptors", descriptors, descriptor_masks)
    save("descriptor_velocity", *_difference(arrays["descriptors"], descriptor_masks, shared, elapsed, bridge=descriptor_bridges))
    spaces["descriptors"] = {"channels": descriptor_names, "mask": "descriptors_valid"}
    _write_coordination(arrays, spaces, signing, signing_valid, timestamp_us, shared, elapsed, save, bridges["signing"])
    spaces["temporal_arrays"] = list(arrays)
    return arrays, spaces
