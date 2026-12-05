"""Bake sparse rest-space skin corrections on the supplied MANUS body meshes (metres)."""
import hashlib
import json
from pathlib import Path
import struct

import numpy as np


ASSETS = Path(__file__).resolve().parents[1] / "web/manus-estudio/assets"
DIGITS = ("thumb", "index", "middle", "ring", "pinky")
TYPES = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-14)


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t*t*(3 - 2*t)


def bell(x, radius):
    return np.exp(-(x/radius)**2)


def read_meshes(path):
    raw = path.read_bytes()
    size = struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20:20+size])
    binary = memoryview(raw)[28+size:]

    def accessor(i):
        a = gltf["accessors"][i]
        width = 1 if a["type"] == "SCALAR" else int(a["type"][-1])
        def read(buf, kind, count):
            v = gltf["bufferViews"][buf["bufferView"]]
            assert not v.get("byteStride")
            return np.frombuffer(binary, TYPES[kind], count, v.get("byteOffset", 0) + buf.get("byteOffset", 0))
        shape = (a["count"], width)
        values = read(a, a["componentType"], a["count"]*width).reshape(shape).copy() if "bufferView" in a else np.zeros(shape)
        if "sparse" in a:
            s = a["sparse"]
            rows = read(s["indices"], s["indices"]["componentType"], s["count"])
            values[rows] = read(s["values"], a["componentType"], s["count"]*width).reshape(-1, width)
        return values

    return raw, gltf, accessor


def sparse_channels(p, faces, minimum_offset=.000002, minimum_normal=.0009):
    """Encode position and welded-normal corrections relative to this rest mesh."""
    _, weld = np.unique(p, axis=0, return_inverse=True)
    def normals(points):
        a,b,c = (points[faces[:,k]] for k in range(3))
        oriented = np.cross(b-a,c-a)
        total = np.zeros((weld.max()+1, 3))
        for k in range(3):
            np.add.at(total, weld[faces[:,k]], oriented)
        return unit(total)[weld]
    neutral = normals(p)
    names_counts, records = [], []
    def add(key, delta):
        delta[np.linalg.norm(delta, axis=1) < minimum_offset] = 0
        normal_delta = normals(p+delta) - neutral
        ids = np.flatnonzero(np.any(delta, axis=1) | (np.linalg.norm(normal_delta, axis=1) > minimum_normal))
        assert len(ids) and p.shape[0] < 65536
        row = np.rint(np.column_stack([delta[ids]*1e6, normal_delta[ids]*8192]))
        assert np.abs(row).max() < 32767
        records.append(np.column_stack([ids, row]).astype("<i4").astype("<i2").tobytes())
        names_counts.append([key, int(ids.size)])
    return names_counts, records, add


def bake(path):
    raw, gltf, accessor = read_meshes(path)
    nodes = gltf["nodes"]
    parents = {c: i for i, node in enumerate(nodes) for c in node.get("children", [])}
    def origin(i):
        node = nodes[i]
        assert not any(k in node for k in ("rotation", "scale", "matrix"))
        return np.array(node.get("translation", [0., 0., 0.])) + (origin(parents[i]) if i in parents else 0)
    hd = path.stem in ("left", "right")
    skin_node = next(n for n in nodes if n["name"] == ("Skin" if hd else "Piel"))
    mesh = gltf["meshes"][skin_node["mesh"]]
    pr = mesh["primitives"][0]
    joints = gltf["skins"][skin_node["skin"]]["joints"]
    bone = {nodes[i]["name"]: origin(i) for i in joints}
    names = np.array([nodes[i]["name"] for i in joints])
    attrs = pr["attributes"]
    p = accessor(attrs["POSITION"]).astype(float)
    weights, owned = accessor(attrs["WEIGHTS_0"]), names[accessor(attrs["JOINTS_0"])]
    if gltf["accessors"][attrs["WEIGHTS_0"]].get("normalized"):
        weights = weights / np.iinfo(weights.dtype).max
    faces = accessor(pr["indices"]).reshape(-1, 3)
    names_counts, records, add = sparse_channels(p, faces)

    for side, sign in (("L", 1), ("R", -1)):
        if hd and side != path.stem[0].upper():
            continue
        def bone_name(name):
            if not hd:
                return f"{name}.{side}"
            if name == "hand":
                return "wrist"
            finger, serial = name[:-1], int(name[-1])-1
            if finger == "thumb":
                return "thumb-" + ("metacarpal", "phalanx-proximal", "phalanx-distal")[serial]
            return finger + "-finger-phalanx-" + ("proximal", "intermediate", "distal")[serial]
        def joint(name):
            return bone[bone_name(name)]
        wrist = joint("hand")
        along = unit(joint("middle1")-wrist)
        across = joint("index1")-joint("pinky1")
        width = np.linalg.norm(across)
        across = unit(across-along*across.dot(along))
        dorsal = unit(np.cross(across,along))*sign
        if hd and dorsal[2]<0:
            dorsal = -dorsal
        ray = p-wrist
        x, y, z = ray@across/width, ray@along/np.linalg.norm(joint("middle1")-wrist), ray@dorsal/width
        hand_names = names if hd else [n for n in names if n.endswith("."+side) and n.split(".")[0].startswith(("hand",*DIGITS))]
        gate = (weights*np.isin(owned,hand_names)).sum(1) * smooth(y,.04,.23)*(1-smooth(y,.91,1.16))
        palm = gate*smooth(-z,-.04,.13)
        back = gate*smooth(z,-.01,.13)
        def offset(amplitude, direction):
            return amplitude[:, None]*direction
        thenar = palm*bell(x-(.06+.28*y),.22)*bell(y-.48,.29)
        if not hd:  # The HD asset already carries its authored Thenar morph.
            add("opposition."+side, offset(width*thenar, -.077*dorsal-.047*across+.016*along))
        add("forward."+side,offset(width*palm*bell(x-(.20+.29*y),.16)*bell(y-.57,.24),-.066*dorsal))
        add("abduct."+side,offset(width*palm*bell(x-.39,.19)*bell(y-.37,.23),-.045*dorsal+.031*across))
        margin = gate*bell(x+.44,.22)*bell(y-.62,.29)
        add("cup."+side, offset(width*margin, -.063*dorsal+.047*across))
        roots = [(joint(d+"1")-wrist)@across/width for d in DIGITS[1:]]
        for d in range(3):
            between = (roots[d]+roots[d+1])*.5
            web = gate*bell(x-between,.102)*bell(y-.86,.096)
            muscle = back*bell(x-between*(.32+.68*y),.095)*bell(y-.63,.23)
            add("spread"+str(d)+"."+side,offset(width*web,-.047*along)+offset(.030*width*muscle,dorsal))
        for d,digit in enumerate(DIGITS):
            root = joint(digit+"1")
            if d and not hd:
                crest = ((root-wrist)@across)/width
                ridge = back*bell(x-crest*(.36+.64*y),.052)*bell(y-.60,.28)
                add("extensor"+str(d)+"."+side, offset(.032*width*ridge,dorsal))
            distal = joint(digit+"3")
            distal_axis = unit(distal-joint(digit+"2"))
            finger_weights = (weights*np.isin(owned,[bone_name(digit+str(i)) for i in (1,2,3)])).sum(1)
            bend = np.zeros(len(p))
            for i,radius in ((1,.135),(2,.102),(3,.080)):
                rel = p-joint(digit+str(i))
                bend += bell(np.linalg.norm(rel,axis=1)/width,radius)*smooth(rel@dorsal/width,-.015,.075)
            if not hd:
                add("knuckle"+str(d)+"."+side, offset(.025*width*bend*finger_weights,dorsal))
            # Flatten the volar pulp. Distal weights and a dorsal exclusion protect the nail and wrist.
            rel = p-distal
            distal_weight = (weights*(owned==bone_name(digit+"3"))).sum(1)
            pad_back = unit(dorsal+across*.9) if d==0 else dorsal
            pulp = distal_weight*smooth(rel@distal_axis/width,.02,.17)*smooth(-rel@pad_back/width,.0,.075)
            add("pulp"+str(d)+"."+side, offset(.018*width*pulp,pad_back))

    # Locate each mouth on its own sculpt using the authored corner displacement.
    if not hd:
        smile = accessor(pr["targets"][mesh["extras"]["targetNames"].index("smile")]["POSITION"])
        amplitude = np.linalg.norm(smile,axis=1)
        corners = p[(amplitude>.63*amplitude.max()) & (p[:,0]>0)]
        cx, cy, cz = np.median(corners,axis=0)
        x, y, z = p.T
        front = smooth(z-cz,-.009,.002)
        lip = front*bell(x/(1.15*cx),1)*bell(y-cy,.012)
        zero = np.zeros(len(x))
        add("pucker",np.column_stack([-.21*x*lip,zero,.0052*lip]))
        add("press",np.column_stack([zero,-.39*(y-cy)*lip,-.0012*lip]))
        cheek = front*bell(abs(x)-cx*1.43,.018)*bell(y-cy-.016,.024)
        add("cheek",np.column_stack([.0027*np.sign(x)*cheek,zero,.0039*cheek]))
    header = json.dumps(dict(version=1, mesh=skin_node["name"], vertices=len(p), channels=names_counts,
                             source=hashlib.sha256(raw).hexdigest()), separators=(",",":")).encode()
    header += b" " * (-len(header)%4)
    target = path.with_suffix(".surface.bin")
    target.write_bytes(struct.pack("<I",len(header)) + header + b"".join(records))
    print(target.name, len(names_counts), target.stat().st_size)


if __name__ == "__main__":
    for name in ("avatar.glb", "avatar-female.glb", "left.glb", "right.glb"):
        bake(ASSETS / name)
