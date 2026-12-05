"""Measure the native skin in the same metre-based bind pose as the MANUS rig."""

import hashlib
import json
import struct
from pathlib import Path

import numpy as np


WEB = Path(__file__).resolve().parents[1] / "web/manus-estudio"
SOURCES = {
    "male": {
        "glb": "197f3c6ad86cd3051e5e7ca571aa9678958050c2011bfc13f050cbec3b9301e4",
        "vertices": 45236
    },
    "female": {
        "glb": "ebd116627fd2996e636d637505be78b5fd4c6478b1a919e1ce0bbc0233dd6325",
        "vertices": 45280
    }
}
REST = json.loads((WEB / "avatar-binding.js").read_text("utf8").splitlines()[0].split(" = ", 1)[1][:-1])
BONES = {j["name"]: j for j in REST}
DIGITS = ["thumb", "index", "middle", "ring", "pinky"]
ARM_STATIONS = [0.18, 0.50, 0.84]
TORSO_X = [0, .125, .25, .375, .5, .625, .75, .82, .88, .92, .96, .985, 1]
HEIGHTS = [.87, .905, .94, .98, 1.02, 1.06, 1.10, 1.14, 1.18, 1.21, 1.24,
           1.26, 1.28, 1.30, 1.32, 1.335, 1.35, 1.375, 1.40, 1.42, 1.44, 1.455, 1.47, 1.48, 1.49]
# Verified against the members of the original zip identified by
# Extrae_Visualiza/docs/verificacion/estudio-integrado.json.
WARDROBE = {
    "female": "bbd382dcf0eb19ef184183dfa9e8be46d5c443ef40e68c6dd731bce905337477",
    "male": "457ba728b14cddf30fdc03b7ec0ded64c29a6c59619c6580bfa0797e95e88f97",
}


def surfaces(name, checksum, mesh_names):
    data = (WEB / "assets" / name).read_bytes()
    assert hashlib.sha256(data).hexdigest() == checksum
    size = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + size])
    start = 28 + size

    def read(index):
        a = gltf["accessors"][index]
        view = gltf["bufferViews"][a["bufferView"]]
        dtype = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}[a["componentType"]]
        cols = {"VEC3": 3, "VEC4": 4, "SCALAR": 1}[a["type"]]
        assert "byteStride" not in view
        offset = start + view.get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.frombuffer(data, dtype, cols * a["count"], offset).reshape(-1, cols)

    names = np.array([gltf["nodes"][i]["name"] for i in gltf["skins"][0]["joints"]])
    out = {}
    for mesh in gltf["meshes"]:
        if mesh["name"] not in mesh_names:
            continue
        primitive, = mesh["primitives"]
        attrs = primitive["attributes"]
        points = read(attrs["POSITION"]).astype(float)
        triangles = read(primitive["indices"]).reshape(-1, 3)
        joints = read(attrs["JOINTS_0"])
        dominant = joints[np.arange(len(points)), read(attrs["WEIGHTS_0"]).argmax(axis=1)]
        out[mesh["name"]] = (points, triangles, names[dominant])
    assert set(out) == set(mesh_names)
    return out


def normalize(v):
    return v / np.linalg.norm(v)


def section_segments(triangles, center, axis):
    """Intersect real triangle edges with the requested station plane."""
    signed = (triangles - center) @ axis
    crossing = (signed.min(axis=1) < 0) & (signed.max(axis=1) >= 0)
    frac, tris = signed[crossing], triangles[crossing]
    hits = np.empty((len(tris), 2, 3))
    count = np.zeros(len(tris), dtype=int)
    for a, b in ((0, 1), (1, 2), (2, 0)):
        valid = ((frac[:, a] < 0) != (frac[:, b] < 0))
        t = (frac[valid, a] / (frac[valid, a] - frac[valid, b]))[:, None]
        hits[valid, count[valid]] = tris[valid, a] + t * (tris[valid, b] - tris[valid, a])
        count[valid] += 1
    assert (count == 2).all()
    if not len(hits):
        raise ValueError(f"Empty skin section at {center}")
    return hits


def section(triangles, center, axis):
    return section_segments(triangles, center, axis).reshape(-1, 3)


def front_at(segments, x):
    """Front-most intersection on either anatomical side, at exact |x|."""
    front = []
    for target in [x, -x]:
        x0, x1 = segments[:, 0, 0], segments[:, 1, 0]
        crossing = (np.minimum(x0, x1) <= target) & (np.maximum(x0, x1) >= target) & (x0 != x1)
        t = (target - x0[crossing]) / (x1[crossing] - x0[crossing])
        z0, z1 = segments[crossing, 0, 2], segments[crossing, 1, 2]
        front.extend(z0 + t * (z1 - z0))
    return float(max(front))


def limb_radius(points, faces, joint_names, names, a, b, fraction):
    """P90 radius about the calibrated bone in a transverse skin section."""
    selected = np.isin(joint_names, names)
    triangles = points[faces[selected[faces].sum(axis=1) >= 2]]
    center = a + fraction * (b - a)
    hit = section(triangles, center, normalize(b - a))
    # UV seams and neighbouring indexed triangles can share positions.
    radius = np.linalg.norm(np.unique(np.round(hit, 7), axis=0) - center, axis=1)
    return float(np.quantile(radius, 0.90))


def trunk_profiles(parts):
    central = ["pelvis", "spine", "chest", "upperChest", "clavicle.L", "clavicle.R", "scapula.L", "scapula.R", "thigh.L", "thigh.R"]
    triangles = []
    untrimmed = []
    for points, faces, names in parts:
        trunk = np.isin(names, central)
        triangles.append(points[faces[trunk[faces].sum(axis=1) >= 2]])
        untrimmed.append(points[faces])
    triangles = np.concatenate(triangles)
    untrimmed = np.concatenate(untrimmed)
    rows, front = [], []
    for height in HEIGHTS:
        segments = section_segments(triangles, [0, height, 0], [0, 1, 0])
        hit = segments.reshape(-1, 3)
        half_width = abs(hit[:, 0]).max()
        # Weights delimit the lateral shoulder boundary only. Within that span
        # the front/back skin may be weighted to the upper arm or neck.
        complete = section_segments(untrimmed, [0, height, 0], [0, 1, 0])
        interior = complete.reshape(-1, 3)
        interior = interior[abs(interior[:, 0]) <= half_width]
        row_front = [front_at(complete, half_width * x) for x in TORSO_X]
        rows.append([height, half_width, interior[:, 2].min(), max(interior[:, 2].max(), max(row_front))])
        front.append(row_front)
    return {"torso": rows, "torsoFront": front}


def head_profile(points, faces, names):
    mask = np.isin(names, ["head", "jaw", "eye.L", "eye.R"])
    head = points[mask]
    triangles = points[faces[mask[faces].sum(axis=1) >= 2]]
    lo, hi = head[:, 1].min(), head[:, 1].max()
    rows = []
    for y in [lo+.001, 1.534, 1.545, 1.565, 1.590, 1.61, 1.632, 1.65, 1.68, 1.71, 1.735, 1.75, hi-.001]:
        hit = section(triangles, [0, y, 0], [0, 1, 0])
        rows.append([y, abs(hit[:, 0]).max(), hit[:, 2].min(), hit[:, 2].max()])
    return rows


def verify_front(parts, profile):
    """Compare interpolated Z to independent section samples between rows/columns."""
    triangles = np.concatenate([points[faces] for points, faces, _ in parts])
    rows, front = np.array(profile["torso"]), np.array(profile["torsoFront"])
    residual, central = [], []
    for i, (a, b) in enumerate(zip(rows, rows[1:])):
        for t in (0.25, 0.5, 0.75):
            height, width = ((1-t)*a + t*b)[:2]
            segments = section_segments(triangles, [0, height, 0], [0, 1, 0])
            outline = (1-t)*front[i] + t*front[i+1]
            # x=1 is the abrupt end of the profile. A ray beyond the skin has
            # no anterior Z to compare. Count such samples independently below.
            for left, right in zip(TORSO_X, TORSO_X[1:]):
                x = (left + right)/2
                try:
                    z = front_at(segments, width*x)
                except ValueError:
                    continue
                delta = z - np.interp(x, TORSO_X, outline)
                residual.append(delta)
                if x < .85:
                    central.append(delta)
    def summary(deltas):
        d = np.array(deltas)*1000
        return {"rays": len(deltas), "absoluteP50Mm": float(np.median(abs(d))),
                "absoluteP95Mm": float(np.quantile(abs(d), .95)), "maxUnderMm": float(d.max()),
                "maxOverMm": float(-d.min())}
    return {"all": summary(residual), "central85PercentWidth": summary(central),
            "attemptedRays": 3*(len(rows)-1)*(len(TORSO_X)-1)}


def measure(points, faces, names):
    result = {}
    by_side = {}
    for side in ("L", "R"):
        suffix = "." + side
        def pos(bone, key="position"):
            return np.array(BONES[bone + suffix][key])

        def radii(group, start, end):
            return [limb_radius(points, faces, names, [name + suffix for name in group],
                                pos(start), pos(end), t) for t in ARM_STATIONS]

        wrist, middle = pos("hand"), pos("middle1")
        along = normalize(middle - wrist)
        wide = pos("pinky1") - pos("index1")
        wide = normalize(wide - along * (wide @ along))
        normal = np.cross(along, wide)
        palm_bones = ["hand", "thumb1"] + [digit + "Meta" for digit in DIGITS[1:]]
        palm = np.isin(names, [b + suffix for b in palm_bones])
        palm_hit = section(points[faces[palm[faces].sum(axis=1) >= 2]], wrist + 0.65 * (middle - wrist), along)
        fingers = {}
        for digit in DIGITS:
            fingers[digit] = []
            for i in (1, 2, 3):
                bone = digit + str(i)
                adjacent = [digit + str(j) + suffix for j in range(1, 4)]
                fingers[digit].append(limb_radius(points, faces, names, adjacent, pos(bone), pos(bone, "end"), 0.5))
        by_side[side] = {
            "upperArm": radii(["upperArm", "forearm"], "upperArm", "forearm"),
            "forearm": radii(["forearm", "forearmTwist", "hand"], "forearm", "hand"),
            "palm": {"halfWidth": np.ptp(palm_hit @ wide)/2, "halfThickness": np.ptp(palm_hit @ normal)/2},
            "fingers": fingers,
        }
    for key in ("upperArm", "forearm"):
        result[key] = np.maximum(by_side["L"][key], by_side["R"][key]).tolist()
    result["palm"] = {k: max(by_side[s]["palm"][k] for s in by_side) for k in by_side["L"]["palm"]}
    result["fingers"] = {d: np.maximum(by_side["L"]["fingers"][d], by_side["R"]["fingers"][d]).tolist() for d in DIGITS}
    return result, by_side


def sleeves(surface):
    points, faces, joints = surface
    result = {}
    for name, ids, end in (("upperArm", ["upperArm", "forearm"], "forearm"),
                            ("forearm", ["forearm", "forearmTwist", "hand"], "hand")):
        values = []
        for t in ARM_STATIONS:
            measured = []
            for side in ("L", "R"):
                a, b = (np.array(BONES[n + "." + side]["position"]) for n in (name, end))
                try:
                    measured.append(limb_radius(points, faces, joints, [n + "." + side for n in ids], a, b, t))
                except ValueError:  # Short sleeve ends before this station.
                    pass
            values.append(round(max(measured), 5) if measured else None)
        result[name] = values
    return result


def rounded(value):
    if isinstance(value, dict):
        return {k: rounded(v) for k, v in value.items()}
    if isinstance(value, list):
        return [rounded(v) for v in value]
    return round(float(value), 5)


def js_module(profiles):
    lines = [
        "// Bind-space metres of the native MANUS meshes and their studio wardrobe.",
        "// Each torso row is [height, half width, back Z, front Z]. torsoFront",
        "// gives the anterior Z at each absolute X fraction of the same row.",
        "export const TORSO_X = " + json.dumps(TORSO_X) + ";",
        "export const CONTACT_PROFILES = {",
    ]
    for name, profile in profiles.items():
        lines.append("  " + name + ": {")
        for k in ("torso", "torsoFront", "head"):
            lines.append("    " + k + ": [")
            for row in profile[k]:
                lines.append("      " + json.dumps(row) + ",")
            lines.append("    ],")
        lines.append("    // Transverse P90 radii at 18%, 50% and 84% of the bone span.")
        for k in ("upperArm", "forearm", "palm"):
            lines.append("    " + k + ": " + json.dumps(profile[k]) + ",")
        lines.append("    fingers: {")
        for digit, radii in profile["fingers"].items():
            lines.append("      " + digit + ": " + json.dumps(radii) + ",")
        lines.extend(["    },", "  },"])
    return "\n".join(lines + ["};", ""])


if __name__ == "__main__":
    references = SOURCES
    details, profiles = {}, {}
    for variant, filename in [("female", "avatar-female.glb"), ("male", "avatar.glb")]:
        meshes = ["Piel", "Short_de_estudio"] + (["Top_de_estudio"] if variant == "female" else [])
        body = surfaces(filename, references[variant]["glb"], meshes)
        num = len(body["Piel"][0])
        assert num == references[variant]["vertices"]
        profile, sides = measure(*body["Piel"])
        profile["head"] = head_profile(*body["Piel"])
        shirt = "Camiseta" if variant == "female" else "Camisa"
        wardrobe = surfaces("wardrobe-" + variant + ".glb", WARDROBE[variant], [shirt, "Vaqueros"])
        clothes = [body["Piel"], *wardrobe.values()]
        profile.update(trunk_profiles(clothes))
        profiles[variant] = rounded(profile)
        details[variant] = {
            "source": filename, "sha256": references[variant]["glb"], "vertices": num,
            "wardrobeSha256": WARDROBE[variant], "sides": rounded(sides),
            "baseOutfit": rounded(trunk_profiles(body.values())),
            "studioSleeve": sleeves(wardrobe[shirt]),
            "frontInterpolation": verify_front(clothes, profiles[variant]),
        }
    output = {"unit": "m", "frame": "MANUS bind", "armStations": ARM_STATIONS, "torsoX": TORSO_X, "profiles": profiles, "measurement": details}
    print(json.dumps(output, ensure_ascii=False))
    module_path = WEB / "contact-profile.js"
    module = js_module(profiles)
    if not module_path.exists() or module_path.read_text("utf8") != module:
        module_path.write_text(module, encoding="utf8")
