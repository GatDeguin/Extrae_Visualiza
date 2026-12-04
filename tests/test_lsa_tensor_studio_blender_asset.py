import json
import struct
from pathlib import Path

import numpy as np


ASSET = (Path(__file__).resolve().parents[1] / "visualization_tools" / "lsa_tensor_studio"
         / "web" / "assets" / "avatar-blender.glb")
DIGITS = ("Thumb", "Index", "Middle", "Ring", "Pinky")


def read_positions():
    data = ASSET.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    assert (magic, version, length) == (b"glTF", 2, len(data))
    json_size, json_kind = struct.unpack_from("<I4s", data, 12)
    assert json_kind == b"JSON"
    document = json.loads(data[20:20 + json_size])
    binary = memoryview(data)[28 + json_size:]
    result = {}
    for node in document["nodes"]:
        if "mesh" not in node:
            continue
        assert not {"matrix", "translation", "rotation", "scale"} & node.keys()
        primitive, = document["meshes"][node["mesh"]]["primitives"]
        assert {"POSITION", "NORMAL", "COLOR_0"} <= primitive["attributes"].keys()
        accessor = document["accessors"][primitive["attributes"]["POSITION"]]
        view = document["bufferViews"][accessor["bufferView"]]
        assert (accessor["componentType"], accessor["type"]) == (5126, "VEC3")
        result[node["name"]] = np.ndarray(
            (accessor["count"], 3), dtype="<f4", buffer=binary,
            offset=view.get("byteOffset", 0) + accessor.get("byteOffset", 0),
            strides=(view.get("byteStride", 12), 4),
        )
    return result


def test_blender_meshes_preserve_runtime_axes_and_editorial_names():
    models = read_positions()
    assert set(models) == {"Torso", "Neck", "Arm", "Sleeve", "Hair", "Ear", "Iris", "Brow", "Nail", "Palm", *DIGITS}
    assert ASSET.stat().st_size < 1_500_000
    for name, bounds in {"Torso": (0, 1), "Neck": (0, 1), "Arm": (.38, 2), "Sleeve": (0, .63), "Brow": (0, 1)}.items():
        np.testing.assert_allclose((models[name][:, 1].min(), models[name][:, 1].max()), bounds, atol=1e-5)
        assert np.isfinite(models[name]).all()
    assert np.any(np.isclose(models["Arm"][:, 1], 1, atol=1e-6))


def test_ear_relief_has_a_recessed_concha_between_the_tragus_and_cartilage_folds():
    ear = read_positions()["Ear"]

    def outer_depth(x, y):
        region = np.linalg.norm(ear[:, :2] - (x, y), axis=1) < .055
        return ear[region, 2].max()

    bowl = outer_depth(-.35, -.14)
    for x, y in [(-.54, -.16), (.33, .03), (.16, .47), (-.14, .275), (.68, .12)]:
        assert outer_depth(x, y) > bowl + .30


def test_static_hair_uses_one_uv_mapped_primitive_and_compact_display_attributes():
    data = ASSET.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + size])
    assert "KHR_mesh_quantization" in doc["extensionsRequired"]
    hair_node = next(node for node in doc["nodes"] if node.get("name") == "Hair")
    primitive, = doc["meshes"][hair_node["mesh"]]["primitives"]
    attrs = {name: doc["accessors"][index] for name, index in primitive["attributes"].items()}
    assert attrs["TEXCOORD_0"]["count"] == attrs["POSITION"]["count"]
    assert attrs["NORMAL"]["componentType"] == 5122 and attrs["NORMAL"]["normalized"]
    assert attrs["COLOR_0"]["componentType"] == 5123 and attrs["COLOR_0"]["normalized"]


def test_hands_keep_joint_levels_and_a_shared_wrist_outline():
    models = read_positions()
    arm, palm = models["Arm"], models["Palm"]
    arm_edge = arm[np.isclose(arm[:, 1], 2), :][:, (0, 2)]
    palm_edge = palm[np.isclose(palm[:, 1], 0), :][:, (0, 2)]
    palm_edge = palm_edge[np.linalg.norm(palm_edge, axis=1) > .01]
    assert len(np.unique(arm_edge, axis=0)) == len(np.unique(palm_edge, axis=0)) == 36
    palm_radii = np.array((55.5, 38.7)) / (2*64.05)
    np.testing.assert_allclose(np.max(np.abs(palm_edge), axis=0), palm_radii, atol=1e-6)
    arm_unit = arm_edge / (.061, .043)
    palm_unit = palm_edge / palm_radii
    distances = np.linalg.norm(arm_unit[:, None, :] - palm_unit[None, :, :], axis=2)
    assert distances.min(axis=1).max() < 1e-6
    assert palm[:, 1].max() > .99

    widths = []
    for name in DIGITS:
        coordinates = models[name]
        assert np.isfinite(coordinates).all()
        stations = coordinates[:, 1]
        np.testing.assert_allclose((stations.min(), stations.max()), (-.375, 3), atol=1e-6)
        for joint in (0, 1, 2, 3):
            assert np.isclose(stations, joint).sum() >= 20
        widths.append(np.max(np.abs(coordinates[np.isclose(stations, 0), 0])))
    assert widths[0] > max(widths[1:3]) and min(widths[1:3]) > widths[3] > widths[4]


def test_exported_hand_sections_match_the_combined_aist_reference():
    # Width and depth at the observed joints, and pad breadth at nail midpoint.
    models = read_positions()
    dimensions = [(None, (19.1,16.5),16.6), ((17.2,16.1),(14.9,12.4),13.3),
                  ((17.3,16.5),(15.2,13.0),14.4), ((16.2,15.4),(14.2,12.1),13.8),
                  ((14.3,13.7),(12.8,11.0),11.4)]
    for name, (proximal, distal, tip) in zip(DIGITS, dimensions, strict=True):
        vertices = models[name]
        for t, expected in ((1,proximal), (2,distal), (2.625,(tip,))):
            if expected is None:
                continue
            ring = vertices[np.isclose(vertices[:, 1], t)][:, (0,2)]
            np.testing.assert_allclose(64.05*np.ptp(ring,axis=0)[:len(expected)], expected, atol=.02)


def test_hand_surface_is_the_editable_atlas_and_fingertips_keep_their_rounding_stations():
    raw = ASSET.read_bytes()
    json_size = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20 + json_size])
    texture = doc["textures"][doc["asset"]["extras"]["handSurfaceTexture"]]
    image = doc["images"][texture["source"]]
    assert image["mimeType"] == "image/jpeg"
    view = doc["bufferViews"][image["bufferView"]]
    start = 28 + json_size + view["byteOffset"]
    atlas = ASSET.parents[2] / "blender" / "hand-surface.jpg"
    assert raw[start:start + view["byteLength"]] == atlas.read_bytes()
    parts = read_positions()
    for digit in DIGITS:
        t = parts[digit][:, 1]
        assert all(np.count_nonzero(np.isclose(t, level)) >= 20 for level in (2.90625, 2.96875, 2.988))


def test_five_pad_depths_skews_and_plates_survive_export():
    parts = read_positions()
    for digit, expected, skew in zip(DIGITS, (14.5,11.3,12.0,11.2,9.5), (-1,-1,-1,1,1), strict=True):
        mesh = parts[digit]
        section = mesh[np.isclose(mesh[:,1], 2.625)]
        np.testing.assert_allclose(64.05 * np.ptp(section[:,2]), expected, atol=.02)
        # Offset of the most volar point relative to the dorsal fingertip.
        assert np.sign(section[section[:,2].argmin(),0] - section[section[:,2].argmax(),0]) == skew
        levels = np.unique(mesh[:,1])
        assert len(levels) == 58
        for pivot in (1,2):
            assert np.count_nonzero(np.abs(levels-pivot) < .12) >= 5
    raw = ASSET.read_bytes()
    size = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20 + size])
    nail = next(node for node in doc["nodes"] if node.get("name") == "Nail")
    profiles = np.array(nail["extras"]["nailProfiles"])
    assert profiles.shape == (5,6) and np.isfinite(profiles).all()
    assert np.all(np.diff(profiles[:,0]) > 0)  # thumb through little finger, transverse arch
    assert np.ptp(profiles[:,4]) > .09 and np.ptp(profiles[:,5]) > .8


def test_commissures_have_individual_heights_and_a_sloping_dorsal_to_palmar_edge():
    palm = read_positions()["Palm"]
    # The three membrane centres, ordered little/ring, ring/middle, middle/index.
    # Search on the exported geometry, which can reorder or split vertices.
    for x, y, z in ((-.34,.865,-.015),(0,.886,-.008),(.35,.875,-.012)):
        root = palm[(abs(palm[:,0]-x)<.034) & (abs(palm[:,1]-y)<.0001) & (abs(palm[:,2]-z)<.0001)]
        assert len(root) > 0
        near = palm[(abs(palm[:,0]-root[0,0])<.035) & (palm[:,1]>.74) & (palm[:,1]<.92)]
        dorsal = near[near[:,2]>.11]
        volar = near[near[:,2]<-.11]
        assert len(dorsal) and len(volar)
        assert np.median(volar[:,1]) > np.median(dorsal[:,1])


def test_short_nails_seat_in_the_lateral_folds_and_beneath_the_cuticle():
    parts = read_positions()
    raw = ASSET.read_bytes()
    size = struct.unpack_from("<I",raw,12)[0]
    doc = json.loads(raw[20:20+size])
    extras = {n["name"]: n.get("extras",{}) for n in doc["nodes"]}
    # Neutral distal bone lengths, in mm, used by the editable study.
    lengths = (.47*53.4,.26*80,.25*90.7,.25*86.3,.26*66.8)
    for name, profile, length in zip(DIGITS, extras["Nail"]["nailProfiles"], lengths, strict=True):
        fit = extras[name]["handFit"]
        length /= 64.05
        setback = min(.10*length,.020)
        reach = np.clip(fit["nailToTip"]-setback,.42*length,.73*length)
        shift = np.clip(.375*length-setback-reach/2,-.075*length,.075*length)
        arch, drop, base_taper, tip_taper = profile[:4]
        levels = np.unique(parts[name][:,1])
        back = {}
        for level in levels[levels >= 2]:
            ring = parts[name][(parts[name][:,1]==level) & (parts[name][:,2]>=0)]
            back[level] = ring[np.argsort(ring[:,0])]
        rims = {}
        for x, y, z in parts["Nail"].astype(float):
            if not (abs(x)>.87 and abs(y)<.65 or y<-.88):
                continue
            base, tip = max(0,-y), max(0,y)
            px = fit["nailRadius"]*x*(1-base_taper*base**1.6-tip_taper*tip**1.7)
            t = 2.625+(shift+y*reach/2)/length
            plate = fit["bedHeight"] + ((z-arch*x*x-drop*tip**1.8-.10*base**3)*.25-.018)*fit["rootRadius"]
            i = np.searchsorted(levels,t)
            before, after = levels[i-1:i+1]
            beds = [np.interp(px,back[k][:,0],back[k][:,2]) for k in (before,after)]
            gap_mm = 64.05*(plate-np.interp(t,(before,after),beds))
            rims.setdefault((round(x,5),round(y,5)),[]).append(gap_mm)
        # Top of the plate submerges proximally; its underside meets both
        # lateral folds. Allow 0.12 mm for slicing between sampled sections.
        assert max(max(v) for (_,y),v in rims.items() if y<-.88) < .12
        assert max(min(v) for (_,y),v in rims.items() if abs(y)<.65) < .12


def test_sleeve_clears_skin_on_overlapping_designed_rings():
    models = read_positions()
    angles = np.linspace(0, 2 * np.pi, 48, endpoint=False)
    directions = np.stack((np.sin(angles), np.cos(angles)))
    stations = np.linspace(.38, .63, 40)

    def envelope(name):
        vertices = models[name]
        levels, indices = np.unique(np.round(vertices[:, 1], 5), return_inverse=True)
        projections = vertices[:, (0, 2)] @ directions
        extents = np.stack([projections[indices == i].max(axis=0) for i in range(len(levels))])
        return np.stack([np.interp(stations, levels, axis) for axis in extents.T])

    assert np.min(envelope("Sleeve") - envelope("Arm")) >= .013
