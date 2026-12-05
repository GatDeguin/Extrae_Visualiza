"""Build the MANUS contact proxy from verified GLBs with Blender in background mode."""

import base64
import hashlib
import json
import struct
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc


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
REGIONS = ["torso", "head", "upperArm.L", "forearm.L", "hand.L", "upperArm.R", "forearm.R", "hand.R"]
# The torso and upper arms retain the full source tessellation at the shoulder seam.
TARGET = [3400, 900, 575, 650, 2400, 575, 650, 2400]
# Four opposing pairs already touch in the authored neutral pose. Region-local
# triangle IDs refer to the pinned torso/upper-arm tessellations above. The last
# field is the measured bind separation in micrometres, rounded up plus 10 µm.
NEUTRAL_SHOULDER_FOLDS = {
    "female": [[2, 2011, 164, 40108], [2, 2011, 167, 40796],
               [5, 453, 163, 40108], [5, 453, 168, 40796]],
    "male": []
}


def region(name):
    base, _, side = name.partition(".")
    if base == "upperArm":
        return "upperArm." + side
    if base.startswith("forearm"):
        return "forearm." + side
    if base.startswith(("hand", "thumb", "index", "middle", "ring", "pinky")):
        return "hand." + side
    if base in ("pelvis", "chest", "upperChest", "spine", "scapula", "clavicle"):
        return "torso"
    if base in ("neck", "neckUpper", "head", "jaw", "eye"):
        return "head"
    return None


def array(gltf, payload, index):
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    assert "byteStride" not in view
    dtype = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1"}[acc["componentType"]]
    width = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[acc["type"]]
    offset = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    return np.frombuffer(payload, dtype, width * acc["count"], offset).reshape(-1, width)


def encode(rows, dtype):
    return base64.b64encode(np.asarray(rows, dtype).tobytes()).decode("ascii")


def decimate(coords, faces, budget):
    # Weld the seams before collapse, including duplicated UV/normal vertices.
    unique, inverse = np.unique(np.round(coords[faces.ravel()], 7), axis=0, return_inverse=True)
    edges = inverse.reshape(-1, 3)
    mesh = bpy.data.meshes.new("contact")
    mesh.from_pydata(unique.tolist(), [], edges.tolist())
    mesh.update()
    obj = bpy.data.objects.new("contact", mesh)
    bpy.context.collection.objects.link(obj)
    modifier = obj.modifiers.new("preserve surface", "DECIMATE")
    modifier.ratio = min(1, budget / len(faces))
    modifier.use_collapse_triangulate = True
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    proxy = evaluated.to_mesh()
    points = [v.co.copy() for v in proxy.vertices]
    triangles = [list(p.vertices) for p in proxy.polygons]
    assert all(len(t) == 3 for t in triangles)
    evaluated.to_mesh_clear()
    bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.meshes.remove(mesh)
    return points, triangles


def morph_positions(gltf, payload, primitive, target):
    accessor = gltf["accessors"][primitive["targets"][target]["POSITION"]]
    sparse = accessor["sparse"]
    assert accessor["componentType"] == 5126 and "bufferView" not in accessor
    indices = sparse["indices"]
    dtype = {5123: "<u2", 5125: "<u4"}[indices["componentType"]]

    def values(row, fmt, count):
        view = gltf["bufferViews"][row["bufferView"]]
        start = view.get("byteOffset", 0) + row.get("byteOffset", 0)
        return np.frombuffer(payload, fmt, count, start)

    result = np.zeros((accessor["count"], 3), dtype=np.float32)
    slots = values(indices, dtype, sparse["count"])
    result[slots] = values(sparse["values"], "<f4", 3 * len(slots)).reshape(-1, 3)
    return result


def build(model, filename):
    data = (WEB / "assets" / filename).read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    assert sha == SOURCES[model]["glb"]
    size, = struct.unpack_from("<I", data, 12)
    gltf = json.loads(data[20:20 + size])
    payload = memoryview(data)[28 + size:]
    mesh = next(m for m in gltf["meshes"] if m["name"] == "Piel")
    primitive, = mesh["primitives"]
    morphs = {s: morph_positions(gltf, payload, primitive, mesh["extras"]["targetNames"].index("biceps." + s))
              for s in ("L", "R")}
    biceps = {s: [] for s in morphs}
    attrs = {k: array(gltf, payload, v) for k, v in primitive["attributes"].items()
             if k in ("POSITION", "JOINTS_0", "WEIGHTS_0")}
    coords, weights, joints = (attrs[k] for k in ("POSITION", "WEIGHTS_0", "JOINTS_0"))
    assert len(coords) == SOURCES[model]["vertices"]
    names = [gltf["nodes"][i]["name"] for i in gltf["skins"][0]["joints"]]
    regions = [region(n) for n in names]
    scores = np.column_stack([np.where(np.array(regions, dtype=object)[joints] == name, weights, 0).sum(axis=1)
                              for name in [*REGIONS, None]])
    faces = array(gltf, payload, primitive["indices"]).reshape(-1, 3)
    labels = scores[faces].sum(axis=1).argmax(axis=1)
    pos, ids, ws, tris, counts = [], [], [], [], []
    for index, name in enumerate(REGIONS):
        original = faces[labels == index]
        points, proxy = decimate(coords, original, TARGET[index])
        counts.append(len(proxy))
        tris.extend([[i + len(pos) for i in tri] for tri in proxy])
        # Project the simplified vertices back onto this region's original triangles.
        # They inherit the original four strongest interpolated skin weights there.
        tree = BVHTree.FromPolygons(coords.tolist(), original.tolist(), all_triangles=True)
        for point in points:
            surface, _, face, _ = tree.find_nearest(point)
            source = original[face]
            bary = poly_3d_calc([Vector(coords[i]) for i in source], surface)
            blend = {}
            for vertex, fraction in zip(source, bary):
                for bone, w in zip(joints[vertex], weights[vertex]):
                    if w > 0:
                        blend[int(bone)] = blend.get(int(bone), 0.) + max(0., fraction) * float(w)
            selected = sorted(blend, key=blend.get, reverse=True)[:4]
            total = sum(blend[i] for i in selected)
            if total < 1e-8:  # Coincident source corners in a zero-area imported triangle.
                selected = [int(joints[source[0], np.argmax(weights[source[0]])])]
                blend = {selected[0]: 1.}
                total = 1.
            byte_weights = [round(255 * blend[i] / total) for i in selected]
            byte_weights[0] += 255 - sum(byte_weights)
            pos.append(np.rint(np.array(surface) * 10000))
            ids.append(selected + [0] * (4 - len(selected)))
            ws.append(byte_weights + [0] * (4 - len(selected)))
            for side, offsets in morphs.items():
                # The native biceps morph acts before skinning, including nearby
                # torso triangles. Sparse micrometre deltas reuse the same weights.
                delta = np.rint(np.asarray(bary) @ offsets[source] * 1e6).astype(int)
                if delta.any():
                    assert np.abs(delta).max() < 32768
                    biceps[side].append([len(pos) - 1, *delta])
    assert len(pos) < 65536 and len(names) < 256
    print(model, len(pos), counts, flush=True)
    return dict(glb=sha, bones=names, counts=counts, positions=encode(pos, "<i2"),
                indices=encode(tris, "<u2"), joints=encode(ids, "u1"), weights=encode(ws, "u1"),
                biceps={s: encode(rows, "<i2") for s, rows in biceps.items()},
                neutralShoulderFolds=NEUTRAL_SHOULDER_FOLDS[model])


profiles = {key: build(key, name) for key, name in [("female", "avatar-female.glb"), ("male", "avatar.glb")]}
(WEB / "skin-contact-data.js").write_text(
    "// Generated by blender/build_contact_mesh.py from the two native skins.\n"
    + "export const skinRegions = " + json.dumps(REGIONS) + ";\n"
    + "export const skinData = " + json.dumps(profiles, indent=2) + ";\n", encoding="utf8")
