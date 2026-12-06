"""Versioned native point slots and overlays for the dense Holistic contract."""
from functools import lru_cache
import json
from pathlib import Path


POINT_COUNT = 553
MAX_GAP_US = 250_000
MIN_ANCHOR_CONFIDENCE = 0.5
OFFSETS = {"pose": 0, "face": 33, "hand_left": 511, "hand_right": 532}
WORLD_SLOTS = (*range(OFFSETS["face"]), *range(OFFSETS["hand_left"], POINT_COUNT))
WORLD_CONTINUITY_RECIPE = "dense-world-v1"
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
VIRTUAL_POINTS = {
    "neck": (11, 12),
    "chest": (11, 12, 23, 24),
    "head": (33 + 33, 33 + 263),
    "mouth_center": (33 + 13, 33 + 14),
    "palm_center_left": (511, 516, 520, 524, 528),
    "palm_center_right": (532, 537, 541, 545, 549),
}

FINGERS = {"thumb": range(1, 5), "index": range(5, 9), "middle": range(9, 13),
           "ring": range(13, 17), "pinky": range(17, 21)}
EYELIDS = {
    "eyelid_upper_left": (362, 398, 384, 385, 386, 387, 388, 466, 263),
    "eyelid_lower_left": (362, 382, 381, 380, 374, 373, 390, 249, 263),
    "eyelid_upper_right": (33, 246, 161, 160, 159, 158, 157, 173, 133),
    "eyelid_lower_right": (33, 7, 163, 144, 145, 153, 154, 155, 133),
}
LIPS = {
    "lip_upper": (61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291,
                  78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308),
    "lip_lower": (61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291,
                  78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308),
    "lip_inner": (78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308,
                  324, 318, 402, 317, 14, 87, 178, 88, 95),
    "lip_outer": (61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291,
                  375, 321, 405, 314, 17, 84, 181, 91, 146),
    "lip_corners": (61, 291, 78, 308),
}


@lru_cache(maxsize=1)
def topology():
    """Describe overlapping views over one immutable indexing convention."""
    source = Path(__file__).with_name("mediapipe_edges.json")
    canonical = json.loads(source.read_text(encoding="utf-8"))
    regions, edges, owners = {}, {}, {}

    def add(name, owner, ids, connections):
        indices = set(ids)
        offset = OFFSETS[owner]
        regions[name] = [offset + i for i in sorted(indices)]
        edges[name] = [[offset + a, offset + b] for a, b in connections
                       if a in indices and b in indices]
        owners[name] = owner

    def vertex_ids(connections):
        return {i for edge in connections for i in edge}

    add("pose", "pose", range(33), canonical["pose"])
    add("torso", "pose", (11, 12, 23, 24), canonical["pose"])
    add("shoulders", "pose", (11, 12), canonical["pose"])
    add("hips", "pose", (23, 24), canonical["pose"])
    add("head_pose", "pose", range(11), canonical["pose"])
    add("face", "face", range(478), canonical["face"])
    for name in ("face_oval", "mouth", "nose", "eye_left", "eye_right", "brow_left", "brow_right"):
        add(name, "face", vertex_ids(canonical[name]), canonical[name])
    for name, ids in (EYELIDS | LIPS).items():
        add(name, "face", ids, canonical["mouth" if name.startswith("lip_") else f"eye_{name.split('_')[-1]}"])
    for name, ids in {
        "forehead": (10, 67, 69, 104, 108, 109, 151, 299, 337, 338, 333, 284, 297),
        "temple_left": (251, 284, 332, 389, 356, 454, 447),
        "temple_right": (21, 54, 103, 162, 127, 234, 227),
        "cheek_left": (280, 330, 346, 347, 348, 352, 376, 411, 425, 426, 427, 454),
        "cheek_right": (50, 101, 117, 118, 119, 123, 147, 187, 205, 206, 207, 234),
        "chin": (148, 149, 150, 152, 175, 176, 199, 377, 378, 379, 400),
        "jaw": (58, 132, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361),
    }.items():
        add(name, "face", ids, canonical["face"])
    for side, iris_center, arm, leg in (
        ("left", 473, (11, 13, 15, 17, 19, 21), (23, 25, 27, 29, 31)),
        ("right", 468, (12, 14, 16, 18, 20, 22), (24, 26, 28, 30, 32)),
    ):
        iris = f"iris_{side}"
        iris_edges = canonical[iris]
        spokes = [[iris_center, i] for i in sorted(vertex_ids(iris_edges))]
        add(iris, "face", (*vertex_ids(iris_edges), iris_center), [*iris_edges, *spokes])
        add(f"arm_{side}", "pose", arm, canonical["pose"])
        add(f"leg_{side}", "pose", leg, canonical["pose"])
        add(f"foot_{side}", "pose", leg[2:], canonical["pose"])
        hand = f"hand_{side}"
        add(hand, hand, range(21), canonical["hand"])
        add(f"palm_{side}", hand, (0, 1, 5, 9, 13, 17), canonical["hand"])
        for finger, ids in FINGERS.items():
            add(f"{finger}_{side}", hand, ids, canonical["hand"])
    return {
        "point_count": POINT_COUNT,
        "components": {key: regions[key] for key in OFFSETS},
        "regions": regions,
        "edges": edges,
        "owners": owners,
        "native_connections": "MediaPipe 0.10.14 official pose, hand and face mesh connections",
        "virtual_points": {
            POINT_COUNT + i: {"name": name, "source_slots": list(slots)}
            for i, (name, slots) in enumerate(VIRTUAL_POINTS.items())
        },
    }


@lru_cache(maxsize=1)
def relationship_edges():
    """Ordered, typed edges for articulator relationships across regions."""
    result = []

    def add(kind, pairs):
        for source, target in pairs:
            result.append({"id": f"{kind}:{source}>{target}", "kind": kind,
                           "source": source, "target": target})

    wrist_and_tips = (0, 4, 8, 12, 16, 20)
    left = [OFFSETS["hand_left"] + i for i in wrist_and_tips]
    right = [OFFSETS["hand_right"] + i for i in wrist_and_tips]
    face_targets = [33 + i for i in (1, 61, 13, 14, 291, 152, 50, 280, 159, 386, 105, 334, 234, 454)]
    body_targets = [7, 8, 11, 12, 13, 14, 15, 16, POINT_COUNT, POINT_COUNT + 1]
    add("hand_hand", ((a, b) for a in left for b in right))
    add("hand_hand", ([(a, POINT_COUNT + 5) for a in left] + [(POINT_COUNT + 4, b) for b in right]))
    for side, hand in (("left", left), ("right", right)):
        add(f"hand_{side}_face", ((a, b) for a in hand for b in face_targets))
        add(f"hand_{side}_body", ((a, b) for a in hand for b in body_targets))
    add("face_internal", ((33 + a, 33 + b) for a, b in (
        (105, 159), (334, 386), (468, 159), (473, 386), (159, 386), (105, 334),
        (50, 61), (280, 291), (14, 152), (61, 291), (13, 14), (50, 280),
    )))
    add("head_body", [(POINT_COUNT + 2, POINT_COUNT), (POINT_COUNT + 2, POINT_COUNT + 1),
                      (33 + 152, POINT_COUNT), (POINT_COUNT + 3, POINT_COUNT + 1)])
    return result
