"""Author the LSA avatar's normalized meshes in Blender 5.3.

Build with Blender in background mode. Coordinates use glTF axes in the
builders, then rotate into Blender at creation. The web rig deforms the
body in shoulder widths and the hands in palm widths.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path

import bpy
from mathutils import Vector


TAU = math.tau
SKIN = (0.658, 0.361, 0.262)
CLOTH = (0.062, 0.166, 0.185)
HAND_SURFACE = Path(__file__).with_name("hand-surface.jpg")


def coordinate(x, y, z):
    return (x, -z, y)


def blend(a, b, weight):
    return a + (b - a) * weight


def toned(color, amount):
    return tuple(max(0, min(1, component * amount)) for component in color)


def smoothstep(value):
    value = min(1.0, max(0.0, value))
    return value * value * (3 - 2 * value)


def bump(value, center, radius):
    return math.exp(-((value - center) / radius) ** 2)


def color_material(name, roughness, coat=0.0):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = 0.49
    tint = material.node_tree.nodes.new("ShaderNodeVertexColor")
    tint.layer_name = "Pigment"
    tint.location = (-260, 180)
    material.node_tree.links.new(tint.outputs["Color"], shader.inputs["Base Color"])
    return material


class Surface:
    def __init__(self):
        self.vertices = []
        self.faces = []
        self.colors = []

    def add_rings(self, count, sides, sample, *, caps=False, cap_start=False, cap_end=False, reverse=False, fan_caps=False):
        first = len(self.vertices)
        for row in range(count):
            for side in range(sides):
                point, rgb = sample(row / (count - 1), side * TAU / sides)
                self.vertices.append(point)
                self.colors.append((*rgb, 1.0))
        for row in range(count - 1):
            for side in range(sides):
                a = first + row * sides + side
                b = first + row * sides + (side + 1) % sides
                polygon = (a, a + sides, b + sides, b)
                self.faces.append(polygon[::-1] if reverse else polygon)
        def close_ring(loop):
            if reverse:
                loop = loop[::-1]
            if not fan_caps:
                self.faces.append(loop)
                return
            center = len(self.vertices)
            self.vertices.append(tuple(sum(self.vertices[i][axis] for i in loop) / sides for axis in range(3)))
            self.colors.append(tuple(sum(self.colors[i][axis] for i in loop) / sides for axis in range(4)))
            self.faces.extend((center, a, b) for a, b in zip(loop, loop[1:] + loop[0:1]))

        if caps or cap_start:
            close_ring(tuple(first + i for i in range(sides)))
        if caps or cap_end:
            last = first + (count - 1) * sides
            close_ring(tuple(last + i for i in reversed(range(sides))))

    def object(self, name, material, collection):
        mesh = bpy.data.meshes.new(f"{name} · sculpted surface")
        mesh.from_pydata([coordinate(*vertex) for vertex in self.vertices], [], self.faces)
        mesh.validate()
        mesh.update()
        pigment = mesh.color_attributes.new(name="Pigment", type="FLOAT_COLOR", domain="POINT")
        mesh.color_attributes.active_color = pigment
        pigment.data.foreach_set("color", [component for color in self.colors for component in color])
        for polygon in mesh.polygons:
            polygon.use_smooth = True
        obj = bpy.data.objects.new(name, mesh)
        mesh.materials.append(material)
        collection.objects.link(obj)
        return obj


def interpolate(rows, t):
    def derivative(index, channel):
        here = rows[index]
        if index == 0:
            other = rows[1]
            return (other[channel] - here[channel]) / (other[0] - here[0])
        if index == len(rows) - 1:
            other = rows[index - 1]
            return (here[channel] - other[channel]) / (here[0] - other[0])
        previous, following = rows[index - 1], rows[index + 1]
        left_width, right_width = here[0] - previous[0], following[0] - here[0]
        left_d = (here[channel] - previous[channel]) / left_width
        right_d = (following[channel] - here[channel]) / right_width
        if left_d * right_d <= 0:
            return 0
        a, b = 2 * right_width + left_width, right_width + 2 * left_width
        return (a + b) / (a / left_d + b / right_d)

    for index, (left, right) in enumerate(zip(rows, rows[1:])):
        if t <= right[0]:
            width = right[0] - left[0]
            u = min(1, max(0, (t - left[0]) / width))
            h00, h10 = (1 + 2 * u) * (1 - u) ** 2, u * (1 - u) ** 2
            h01, h11 = u * u * (3 - 2 * u), u * u * (u - 1)
            return tuple(h00 * left[k] + h01 * right[k] + width * (
                h10 * derivative(index, k) + h11 * derivative(index + 1, k)) for k in range(1, len(left)))
    return rows[-1][1:]


def body_templates(collection, skin, cloth):
    """Build elliptical sections with asymmetric muscle and garment volumes."""
    torso = Surface()
    torso_rows = (
        (0.00, .131, .103), (.026, .163, .115), (.080, .354, .148), (.150, .508, .174),
        (.210, .535, .200), (.310, .518, .227), (.423, .489, .241), (.528, .456, .229),
        (.660, .420, .211), (.830, .397, .195), (.942, .409, .191), (1.0, .401, .183),
    )

    def trunk(t, angle):
        width, depth = interpolate(torso_rows, t)
        lateral, forward = math.sin(angle), math.cos(angle)
        front, rear = max(0, forward), max(0, -forward)
        # Small volumes of trapezius, pectorals and scapulae follow a shared torso frame.
        trapezius = .024 * bump(t, .112, .090) * abs(lateral) * rear
        pectoral = .022 * bump(t, .352, .135) * bump(abs(lateral), .47, .29) * front
        scapula = .015 * bump(t, .293, .142) * bump(abs(lateral), .59, .29) * rear
        fold = .0035 * math.sin(11 * angle + t * 28) * bump(t, .81, .18)
        x = lateral * (width + fold + trapezius)
        z = forward * (depth + fold + pectoral + scapula) + .017 * bump(t, .44, .35)
        collar = .77 if t < .038 else 1.0
        hem = .84 if t > .948 else 1.0
        seam = 0.95 + .05 * math.sin(6 * angle + 9 * t) ** 2
        return (x, t, z), toned(CLOTH, collar * hem * seam)

    torso.add_rings(31, 52, trunk, cap_end=True, fan_caps=True, reverse=True)

    neck = Surface()
    neck_rows = (
        (0, .163, .134), (.19, .148, .120), (.40, .123, .105),
        (.62, .115, .103), (.84, .128, .108), (1, .142, .115),
    )

    def throat(t, angle):
        width, depth = interpolate(neck_rows, t)
        lateral, forward = math.sin(angle), math.cos(angle)
        front = max(0, forward)
        sternomastoid = .013 * bump(t, .49, .37) * bump(abs(lateral), .65 - .20 * t, .27) * front
        larynx = .008 * bump(t, .69, .14) * front ** 7
        rear = .012 * bump(t, .26, .21) * max(0, -forward) ** 3
        tint = .98 + .04 * front - .07 * bump(t, .83, .19) * max(0, -forward)
        return (lateral * width, t, forward * (depth + sternomastoid + larynx + rear)), toned(SKIN, tint)

    neck.add_rings(22, 36, throat, reverse=True)

    arm = Surface()
    arm_rows = (
        (.38, .122, .111), (.56, .107, .102), (.73, .096, .087),
        (.92, .070, .062), (1.00, .068, .069), (1.10, .075, .070),
        (1.29, .089, .073), (1.46, .079, .067), (1.67, .071, .055),
        (1.86, .065, .047), (2.00, .061, .043),
    )

    def arm_section(t, lateral, forward):
        width, depth = interpolate(arm_rows, t)
        olecranon = .012 * bump(t, 1.0, .10) * max(0, -forward) ** 5
        biceps = .017 * bump(t, .61, .22) * max(0, forward) ** 4
        brachioradial = .012 * bump(t, 1.29, .24) * max(0, lateral) ** 3 * smoothstep((2 - t) / .10)
        tendon = .006 * bump(t, 1.84, .17) * max(0, forward) ** 5 * smoothstep((2 - t) / .10)
        embedded = .77 + .23 * smoothstep((t - .39) / .17)
        return embedded * (width + brachioradial), embedded * (depth + olecranon + biceps + tendon)

    def exposed_arm(u, angle):
        t = blend(.38, 1.0, 2 * u) if u <= .5 else blend(1.0, 2.0, 2 * u - 1)
        lateral, forward = math.sin(angle), math.cos(angle)
        width, depth = arm_section(t, lateral, forward)
        tint = 1 - .090 * bump(t, 1.02, .057) * max(0, -forward)
        tint += .032 * max(0, forward) * smoothstep((2 - t) / .14)
        return (lateral * width, t, forward * depth), toned(SKIN, tint)

    # The elbow is an explicit sampled ring, shared by both sides of the bend.
    arm.add_rings(55, 36, exposed_arm, reverse=True)

    sleeve = Surface()
    sleeve_rows = ((0, .078, .070), (.07, .129, .117), (.19, .146, .129), (.33, .134, .125),
                   (.49, .126, .124), (.59, .126, .123), (.63, .123, .120))

    def sewn_sleeve(u, angle):
        t = u * .63
        width, depth = interpolate(sleeve_rows, t)
        lateral, forward = math.sin(angle), math.cos(angle)
        deltoid = .016 * bump(t, .16, .16) * max(0, lateral) ** 2
        drape = .006 * math.sin(7 * angle + 26 * t) * bump(t, .51, .13)
        cuff = .72 if t > .565 else 1.0
        stitching = .86 if abs(t - .553) < .009 else 1.0
        width += deltoid + drape
        depth += drape
        if t >= .35:
            skin_width, skin_depth = arm_section(max(.38, t), lateral, forward)
            allowance = .018 + .005 * bump(t, .608, .025)
            width, depth = max(width, skin_width + allowance), max(depth, skin_depth + allowance)
        return (lateral * width, t, forward * depth), toned(CLOTH, cuff * stitching)

    sleeve.add_rings(36, 36, sewn_sleeve, cap_start=True, reverse=True)
    outputs = []
    for name, surface, material in (
        ("Torso", torso, cloth), ("Neck", neck, skin), ("Arm", arm, skin), ("Sleeve", sleeve, cloth),
    ):
        outputs.append(surface.object(name, material, collection))
    return outputs


def hair_sculpt(collection, hair):
    """A short side part, built along comb lines from an off-centre occipital whorl."""
    import random

    rng = random.Random(3809)
    surface = Surface()
    uv = []
    crown = Vector((.22, .91, -.35)).normalized()
    # Polar angle at forehead, receding temples, points in front of the ears,
    # arch over each helix, then the longer taper below the occipital bone.
    outline = ((0, .835), (.34, .798), (.69, .817), (.94, .895), (1.18, 1.055),
               (1.36, 1.18), (1.49, 1.46), (1.55, 1.53), (1.66, 1.33),
               (1.79, 1.285), (1.92, 1.365), (2.10, 1.65), (2.35, 1.91),
               (2.74, 2.045), (math.pi, 2.08))

    def growing_point(t, phi, offset):
        forward = max(0., math.cos(phi))
        # The part combs across the forehead. The short back grows down from
        # the same whorl, with less lift and only a slight spiral.
        arc = math.sin(math.pi * t)
        turn = .88 * max(0, 1 - t) ** 1.65 + (.12 + .60 * forward) * arc
        a = phi + turn
        azimuth = abs(math.atan2(math.sin(a), math.cos(a)))
        theta = interpolate(outline, azimuth)[0]
        theta += .018 * math.sin(3 * a + .7) + .009 * math.sin(9 * a - .3)
        theta += .005 * math.sin(41 * a + 1.2 * math.sin(7 * a))
        rim = Vector((math.sin(theta) * math.sin(a), math.cos(theta), math.sin(theta) * math.cos(a)))
        angle = math.acos(max(-1, min(1, crown.dot(rim))))
        direction = (crown * math.sin((1 - t) * angle) + rim * math.sin(t * angle)) / math.sin(angle)
        x, y, z = direction
        pompadour = bump(x, -.24, .70) * bump(z, .40, .56) * smoothstep((y - .30) / .55)
        pompadour *= .55 + .45 * smoothstep((1 - t) / .24)
        whorl = smoothstep(t / .23)
        phase = phi + .036 * math.sin(5 * phi - 1.7 * t) + .016 * math.sin(13 * phi + 2 * t)
        locks = .5 * math.cos(19 * phase) + .32 * math.cos(32 * phase + .4) + .18 * math.sin(48 * phase)
        part = bump(math.sin((phi - .52) / 2), 0, .028) * whorl * smoothstep((1.06 - t) / .18)
        root = smoothstep((t - .76) / .24)
        # The parietal eminences are wider than an ellipsoid. This section
        # follows the skull where the forehead oval turns into the occiput.
        lateral = abs(x) / max(.001, math.hypot(x, z))
        radius = 1.013 + .049 * bump(y, .64, .36) * (.34 + .66 * lateral)
        radius += .069 * max(0, z) * smoothstep((y - .12) / .38)
        radius -= .155 * smoothstep((-y - .06) / .54) * smoothstep((-z - .25) / .60)
        radius += .115 * pompadour + .008 * locks * whorl * (1 - .6 * root) - .024 * part + offset
        point = direction * radius
        point.y += .035 * pompadour
        point.x -= .034 * pompadour
        chestnut = (.071, .037, .021)
        dye = 1.03 + whorl * (.17 * locks + .07 * math.sin(8 * phase + 1.1)) - .19 * root
        tint = toned(chestnut, dye)
        return point, tuple(blend(c, scalp, .30 * part) for c, scalp in zip(tint, (.22, .103, .061)))

    def vertex(t, phi, offset=0, shade=1):
        point, rgb = growing_point(t, phi, offset)
        index = len(surface.vertices)
        surface.vertices.append(point)
        surface.colors.append((*toned(rgb, shade), 1.))
        uv.append((phi / TAU + .5, t))
        return index

    sides, levels = 140, 25
    pole = vertex(0, 0)
    previous = []
    for row in range(1, levels + 2):
        # Turn the last few millimetres inward so the hairline meets the skin
        # when viewed from below. This also gives the nape a tapered section.
        folded = row > levels
        t = 1.012 if folded else row / levels
        ring = [vertex(t, side * TAU / sides - math.pi, -.095 if folded else 0, .79 if folded else 1)
                for side in range(sides)]
        for side, b in enumerate(ring):
            c = ring[(side + 1) % sides]
            if previous:
                surface.faces.append((previous[side], b, c, previous[(side + 1) % sides]))
            else:
                surface.faces.append((pole, b, c))
        previous = ring

    # Fine opaque tapered clumps share the substrate material and draw call.
    # Each emerges from the surface, bows slightly over it, and beds down
    # again. A separate row breaks the cut edge into short individual tips.
    for band, count in enumerate((83, 102, 128)):
        for i in range(count):
            phi = TAU * (i + rng.uniform(-.43, .43)) / count - math.pi
            if band == 0:
                start, end = rng.uniform(.05, .28), rng.uniform(.43, .66)
            elif band == 1:
                start, end = rng.uniform(.29, .53), rng.uniform(.71, .96)
            else:
                start, end = rng.uniform(.67, .85), rng.uniform(1.002, 1.031)
            across = rng.uniform(.006, .018) if band < 2 else rng.uniform(.003, .012)
            lift = rng.uniform(.007, .022) * (1 if band < 2 else .55)
            drift = rng.uniform(-.058, .058)
            tone = rng.uniform(.74, 1.30)
            previous = None
            for station in range(7):
                s = station / 6
                t = blend(start, end, s)
                arch = math.sin(math.pi * s)
                mid = phi + drift * (s + .42 * arch)
                width = across * (.035 + .965 * arch ** .66) / max(.35, t)
                height = lift * arch - (.0035 if band < 2 else .0015)
                ribbon = [vertex(t, mid + width * lane, height + .0019 * arch * (1 - abs(lane)),
                                 blend(1, tone, .55 + .45 * arch)) for lane in (-1, 0, 1)]
                if previous:
                    for lane in range(2):
                        surface.faces.append((previous[lane], ribbon[lane], ribbon[lane + 1], previous[lane + 1]))
                previous = ribbon

    fiber_material = hair.copy()
    fiber_material.name = "Cabello · castaño peinado"
    nodes, links = fiber_material.node_tree.nodes, fiber_material.node_tree.links
    shader = nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .59
    shader.inputs["Coat Weight"].default_value = .025
    # Editable microrelief in Blender. The web material samples the same
    # comb-aligned UVs at a mip level appropriate to the pixel footprint.
    coords = nodes.new("ShaderNodeTexCoord")
    coords.location = (-850, -100)
    stretch = nodes.new("ShaderNodeVectorMath")
    stretch.operation = "MULTIPLY"
    stretch.inputs[1].default_value = (1, .075, 1)
    stretch.location = (-650, -100)
    wave = nodes.new("ShaderNodeTexWave")
    wave.label = "Fibras peinadas"
    wave.bands_direction = "X"
    wave.inputs["Scale"].default_value = 87
    wave.inputs["Distortion"].default_value = 1.15
    wave.location = (-450, -100)
    relief = nodes.new("ShaderNodeBump")
    relief.inputs["Strength"].default_value = .22
    relief.inputs["Distance"].default_value = .001
    relief.location = (-200, -100)
    links.new(coords.outputs["UV"], stretch.inputs[0])
    links.new(stretch.outputs["Vector"], wave.inputs["Vector"])
    links.new(wave.outputs["Fac"], relief.inputs["Height"])
    links.new(relief.outputs["Normal"], shader.inputs["Normal"])
    obj = surface.object("Hair", fiber_material, collection)
    # U runs across fibres and V along their length. Keep the nape seam and
    # the whorl continuous at mipmapped viewing distances.
    mesh = obj.data
    layer = mesh.uv_layers.new(name="Dirección de fibra")
    for face in mesh.polygons:
        corners = [uv[v] for v in face.vertices]
        wraps = max(u for u, _ in corners) - min(u for u, _ in corners) > .5
        corners = [(u + int(wraps and u < .5), v) for u, v in corners]
        if face.vertices[0] == pole:
            corners[0] = ((corners[1][0] + corners[2][0]) / 2, 0)
        for loop, value in zip(face.loop_indices, corners):
            layer.data[loop].uv = value
    return obj


def outer_ear(collection, skin):
    surface = Surface()

    # In the outer view +X points toward the nape. Define cartilage in the
    # plane of the pinna so the cross-sections follow its actual curved folds.
    def fold(x, y, path, radius):
        nearest = math.inf
        for (ax, ay), (bx, by) in zip(path, path[1:]):
            dx, dy = bx - ax, by - ay
            along = min(1, max(0, ((x - ax) * dx + (y - ay) * dy) / (dx*dx + dy*dy)))
            nearest = min(nearest, (x - ax - along*dx)**2 + (y - ay - along*dy)**2)
        return math.exp(-nearest / radius**2)

    stem = ((.06, -.44), (.28, -.28), (.37, -.03), (.35, .16), (.26, .31))
    superior = ((.26, .31), (.17, .44), (.13, .57))
    inferior = ((.26, .31), (.12, .28), (-.07, .28), (-.22, .34))
    crus = ((-.60, .26), (-.48, .19), (-.34, .11), (-.12, .10))

    def sample(t, theta):
        outer = t <= 24 / 32
        radius = min(1, .008 + .992 * (t * 32 / 24 if outer else (1 - t) * 4))
        u, y = radius * math.cos(theta), radius * math.sin(theta)
        x = u * (.87 + .15 * y) + .15 * y + .055 * y*y
        x += .095 * bump(y, -.37, .24) * max(0, -u)  # intertragic notch
        edge = math.sqrt(max(0, 1 - radius*radius))
        base = .14 + .13 * x + .05 * y
        if not outer:
            return (x, y, base - .76 * edge), toned(SKIN, .93 + .04 * y)
        rim = bump(radius, .845, .105) * (.40 + .60 * smoothstep((y + .78) / .53))
        ridge = fold(x, y, stem, .104)
        branches = max(fold(x, y, superior, .095), fold(x, y, inferior, .075))
        bowl = bump(x, -.14, .39) * bump(y, -.12, .36)
        meatus = bump(x, -.35, .155) * bump(y, -.14, .18)
        tragus = bump(x, -.53, .145) * bump(y, -.16, .20)
        antitragus = bump(x, -.025, .16) * bump(y, -.48, .14)
        lobule = bump(x, -.03, .47) * bump(y, -.75, .25)
        relief = (.30 + .62 * rim + .35 * max(ridge, .83 * branches)
                  + .25 * fold(x, y, crus, .084) - .22 * bowl - .15 * meatus
                  + .50 * tragus + .27 * antitragus + .23 * lobule)
        z = base + edge ** .55 * relief
        shade = 1.0 - .115 * bowl - .30 * meatus + .055 * rim
        tint = (SKIN[0] * shade * (1 + .055 * bowl), SKIN[1] * shade * (1 - .065 * bowl),
                SKIN[2] * shade * (1 - .08 * bowl))
        return (x, y, z), tint

    surface.add_rings(33, 64, sample, caps=True, fan_caps=True)
    return surface.object("Ear", skin, collection)


def iris_lens(collection, glass):
    surface = Surface()

    def sample(t, theta):
        r = max(.004, t)
        fiber = .5 + .5 * math.sin(theta * 57 + math.sin(theta * 13) * .85 + r * 14)
        narrow = .5 + .5 * math.sin(theta * 91 - r * 12 + 1.6 * math.sin(theta * 5))
        amber = bump(r, .52, .18)
        limbus = 1 - .72 * smoothstep((r - .83) / .17)
        base = (.136 + .090 * amber, .186 + .018 * amber, .111 - .047 * amber)
        rgb = toned(base, limbus * (.55 + .57 * fiber + .20 * narrow))
        return (r * math.cos(theta), r * math.sin(theta), .34 * (1 - r * r)), rgb

    surface.add_rings(18, 96, sample)
    return surface.object("Iris", glass, collection)


def eyebrow(collection, hair):
    surface = Surface()

    def sample(t, theta):
        s = math.sin(theta)
        forward = math.cos(theta)
        taper = interpolate(((0, .025), (.19, .53), (.40, .79), (.67, 1), (.91, .91), (1, .25)), t)[0]
        grain = 0.5 + 0.5 * math.sin(t * 280 + 3.8 * s + math.sin(t * 75) * 0.65)
        x = (.39 * s + .035 * math.sin(t * 120) * abs(s) ** 4) * taper
        z = .005 + .008 * max(0, forward) * taper
        edge = abs(s) ** 3
        tint = (0.082 + .049 * grain, 0.042 + .024 * grain, 0.027 + .015 * grain)
        rgb = tuple(blend(a, b, .38 * edge) for a, b in zip(tint, SKIN))
        return (x, t, z), rgb

    surface.add_rings(75, 18, sample, reverse=True)
    return surface.object("Brow", hair, collection)


# Shape deltas from the shared plate, followed by pigment controls. These
# are sculpt settings, in its local coordinates, rather than measured sizes.
NAIL_PROFILES = (
    (-.19, -.10, .04, .03, .78, 1.15),  # thumb
    (0, .02, .09, .05, .82, .67),       # index
    (.045, -.035, .07, .065, .79, .77),
    (.10, .055, .13, .085, .84, .47),
    (.18, .12, .18, .115, .88, .25),    # little finger
)


def nail_shape(point, profile):
    x, y, z = point
    arch, drop, basal_taper, tip_taper, _, _ = profile
    base, tip = max(0, -y), max(0, y)
    z -= arch*x*x + drop*tip**1.8 + .10*base**3
    x *= 1 - basal_taper*base**1.6 - tip_taper*tip**1.7
    return Vector((x, y, z))


def nail_pigment(x, y, edge=.77, moon=1.0):
    free_edge = smoothstep((y - edge + .13*x*x + .014*math.sin(16*x)) / .095)
    lunula = moon * smoothstep((-.56 - .34*x*x - y) / .10) * bump(x, 0, .63)
    side_fold = bump(abs(x), .87, .11) * bump(y, -.06, .78)
    pink = bump(y, .30, .50) * bump(x, .06, .85)
    return (.69 + .13*free_edge + .026*lunula - .055*side_fold,
            .38 + .32*free_edge + .125*lunula - .035*pink - .07*side_fold,
            .34 + .30*free_edge + .112*lunula - .018*pink - .05*side_fold)


def nail_plate(collection, keratin):
    surface = Surface()

    def sample(t, theta):
        t = blend(.003, .997, t)
        s = math.sin(math.pi * t)
        cap = math.cos(math.pi * t)
        x = math.copysign(abs(math.cos(theta)) ** .62, math.cos(theta)) * s
        y = math.copysign(abs(math.sin(theta)) ** .66, math.sin(theta)) * s
        x *= 1 - .055 * y * y - .045 * y
        # A thin arched shell wraps the sides of the bed and descends toward the tip.
        z = .30 * cap - .87 * x * x - .61 * max(0, y) ** 1.8
        z += .015 * math.sin(27*x + .35*y) * max(0, cap)
        return (x, y, z), nail_pigment(x, y)

    surface.add_rings(18, 40, sample, caps=True)
    plate = surface.object("Nail", keratin, collection)
    plate["nailProfiles"] = {digit[0]: list(profile) for digit, profile in zip(DIGITS, NAIL_PROFILES, strict=True)}
    return plate


def study_thumb_dorsal(track, dorsal):
    """Reference for the right-handed canonical study, also used by the web rig."""
    metacarpal, proximal, distal = ((b - a).normalized() for a, b in zip(track, track[1:]))
    forward = Vector((0,1,0))
    radial = forward.cross(dorsal).normalized()
    reference = forward.rotation_difference(metacarpal) @ (dorsal*.51 + radial*.86).normalized()
    result = reference.copy()
    for shaft, following, weight in ((metacarpal, proximal, 1.45), (proximal, distal, 2.25)):
        bend = shaft * following.dot(shaft) - following
        strength = bend.length
        if strength >= .08:
            outward = shaft.rotation_difference(metacarpal) @ bend.normalized()
            agreement = smoothstep((outward.dot(reference) + .24) / .60)
            result += outward * (weight * strength * agreement)
    return result.normalized()


def study_palm_pose(landmarks, sockets, width):
    """Fit the editable palm to its five digit sections as in fitBlenderPalm."""
    wrist = Vector((0, 0, 0))
    knuckles = [Vector(digit[0]) for digit in landmarks[:0:-1]]
    crown = sum(knuckles, Vector()) / 4
    knuckle_line = knuckles[-1] - knuckles[0]
    along = Vector(landmarks[2][0]).normalized()
    knuckle_line /= width
    across = (knuckle_line - along * knuckle_line.dot(along)).normalized()
    axis = across.cross(along).normalized()
    cmc = Vector(landmarks[0][0])
    metacarpal = (Vector(landmarks[0][1]) - cmc) / width
    thumb_mcp = Vector(landmarks[0][1])
    separation = smoothstep(((thumb_mcp-knuckles[-1]).length/width-.37)/.55)
    thumb_rest = wrist.lerp(crown,.58/.94) + (across.lerp(knuckle_line,.58**2)*.70-axis*.028)*width
    ray_shift = cmc.lerp(thumb_mcp,.5)-thumb_rest
    mc_x, mc_y, mc_z = metacarpal.dot(across), metacarpal.dot(along), metacarpal.dot(axis)
    deviations = [joint - crown + knuckle_line * ((.5 - i / 3) * width)
                  for i, joint in enumerate(knuckles)]

    def pose(point, branch, influence):
        x, level, z = point
        center = wrist.lerp(crown, min(1, level / .94))
        horizontal = across.lerp(knuckle_line, level * level)
        original = center + (horizontal * x + axis * z) * width
        slot = min(3, max(0, (x + .5) * 3))
        cell = min(2, int(slot))
        drape = smoothstep((level - .32) / .58)
        correction = deviations[cell].lerp(deviations[cell + 1], smoothstep((slot - cell - .14) / .72)) * drape
        radial_weight = smoothstep((level-.015)/.415)*(1-smoothstep((level-.59)/.36))*smoothstep((x+.08)/.61)
        correction += ray_shift*radial_weight
        if z>0 and x>.10 and .39<level<.93:
            belly = bump(x,.37,.19)*bump(level,.68,.20)
            correction += axis*width*(1-influence)*belly*(.032-.029*separation)*smoothstep(z/.13)
        if z < -.015 and level < .90 and x > -.18 and mc_x ** 2 + mc_y ** 2 > .002:
            delta = (original + correction - cmc) / width
            rx, ry = delta.dot(across), delta.dot(along)
            u = min(.58, max(0, (rx * mc_x + ry * mc_y) / (mc_x ** 2 + mc_y ** 2)))
            belly = math.exp(-((rx - u * mc_x) ** 2 + (ry - u * mc_y) ** 2) / .045)
            pad = min(.29, max(0, delta.dot(axis) - u * mc_z + .085))
            extent = smoothstep((x+.18)/.155) * (1-smoothstep((level-.74)/.16))
            correction -= axis * (width * belly * pad * extent * smoothstep((-z - .015) / .095))
        web_fit = (smoothstep((level - .54) / .195) * (1 - smoothstep((level - .735) / .205))
                   * smoothstep((x - .37) / .18))
        if web_fit:
            target = thumb_mcp.lerp(knuckles[-1], .55) - along*width*(.06+.12*separation)
            target += (horizontal * (x - .55) + axis * (.72 * z)) * width
            pull = target - original - correction
            correction += pull * ((.58+.16*separation) * web_fit * min(1, .16*width/max(pull.length, 1e-8)))
        # Carry the little finger's surface direction down the ulnar flank.
        # This makes a broad transition before the much shorter digit collar
        # takes the full socket transform during strong abduction.
        margin = smoothstep((-x-.32)/.28) * smoothstep((level-.49)/.42)
        if margin:
            joint, side_axis, outward, tangent = sockets[4]
            target = joint + (side_axis*(x+.5) + outward*z)*width
            target += tangent*(level-1)*Vector(landmarks[2][0]).length
            delta = target - original - correction
            correction += delta * (.74*margin * min(1, .22*width/max(delta.length, 1e-8)))
        if influence and branch:
            lobe = 4 - branch
            joint, horizontal, outward, tangent = sockets[branch]
            target = joint + (horizontal * (x - (lobe / 3 - .5)) + outward * z) * width
            target += tangent * (level - 1) * Vector(landmarks[2][0]).length
            correction = correction.lerp(target - original, influence)
        elif influence:
            joint, horizontal, outward, tangent = sockets[0]
            dx, dy = x - .70, level - .58
            target = joint + width * (tangent * (.868 * dx + .497 * dy)
                                      + horizontal * (.497 * dx - .868 * dy) + outward * (z + .028))
            correction = correction.lerp(target - original, influence)
        return original + correction

    return pose


# Digit widths and tip pads vary by finger. Integer levels are the tracked joints.
DIGITS = (
    ("Thumb", .129, 1.10, .77, .89),
    ("Index", .100, 1.00, .83, .82),
    ("Middle", .104, .97, .81, .85),
    ("Ring", .094, .97, .80, .84),
    ("Pinky", .082, .96, .78, .79),
)
# AIST hand dimensions, combined sample, millimetres. B03 is an external
# breadth. Approximate the centre span of MCP2–MCP5 by removing half of
# the adjacent measured digit widths before using it as a rig unit.
MCP_SPAN = 79.8 - (17.2 + 14.3) / 2
THUMB_SOCKET = .75  # The first web extends nearly to the MCP.
PALM_WRIST = (55.5/(2*MCP_SPAN), 38.7/(2*MCP_SPAN))
# PIP width/depth, DIP width/depth, fingertip width, nail width, nail base
# to fingertip. The thumb has one IP joint, at marker 3 (station 2).
HAND_SECTIONS = {
    "Thumb": (None, None, 19.1, 16.5, 16.6, 14.0, 15.2),
    "Index": (17.2, 16.1, 14.9, 12.4, 13.3, 10.4, 13.6),
    "Middle": (17.3, 16.5, 15.2, 13.0, 14.4, 10.9, 14.5),
    "Ring": (16.2, 15.4, 14.2, 12.1, 13.8, 10.1, 14.6),
    "Pinky": (14.3, 13.7, 12.8, 11.0, 11.4, 8.1, 11.9),
}

# Nail-midpoint depth in mm, centre and lateral skew of the volar pulp,
# lateral crown of the condyles, and offset of the interphalangeal folds.
# The published AIST nail series supplies breadth only. These five depth
# and shape profiles are explicit editable sculpt choices.
FINGER_SCULPT = {
    "Thumb":  (14.5, 2.55, -.150, .093, -.025),
    "Index":  (11.3, 2.64, -.080, .084,  .015),
    "Middle": (12.0, 2.61, -.025, .090, -.010),
    "Ring":   (11.2, 2.58,  .075, .074,  .023),
    "Pinky":  ( 9.5, 2.67,  .140, .048,  .038),
}

# The existing 58 rings are concentrated near sockets, hinges, cuticle and
# pulp. Keep the tracked joints, the simplified rig levels and the measured
# cross-sections exactly representable.
DIGIT_LEVELS = tuple(tick / 128 for tick in (
    -48, -37, -32, -24, -12, 0, 16, 32, 43, 56, 64, 81, 96, 102,
    107, 112, 116, 120, 124, 128, 132, 136, 141, 146, 150, 154, 160,
    171, 192, 211, 224, 231, 238, 244, 248, 252, 256, 263, 272, 280,
    288, 292, 298, 302, 306, 311, 320, 328, 336, 344, 352, 360, 366,
    372, 376, 380,
)) + (2.988, 3.)


def calibrate_digit(surface, name):
    pip_w, pip_d, dip_w, dip_d, pad_w, nail_w, nail_to_tip = HAND_SECTIONS[name]
    targets = [(2, dip_w, dip_d), (2.625, pad_w, FINGER_SCULPT[name][0])]
    if pip_w is not None:
        targets.insert(0, (1, pip_w, pip_d))
    gains = []
    for t, width, depth in targets:
        ring = [(x,z) for x,y,z in surface.vertices if abs(y-t) < 1e-6]
        xs, zs = zip(*ring)
        gx = width / (MCP_SPAN * (max(xs)-min(xs)))
        gz = depth / (MCP_SPAN * (max(zs)-min(zs)))
        gains.append((t, gx, gz))
    # Constant outside measured stations avoids extrapolation at either end.
    for i, (x,t,z) in enumerate(surface.vertices):
        near = min(max(t, gains[0][0]), gains[-1][0])
        gx, gz = interpolate(gains, near)
        surface.vertices[i] = (x*gx, t, z*gz)
    bed = max(z for _,t,z in surface.vertices if abs(t-2.625) < 1e-6)
    root_station = THUMB_SOCKET if name == "Thumb" else .125
    root = [(x,z) for x,t,z in surface.vertices if abs(t-root_station) < 1e-6]
    outer_sections = []
    for level in DIGIT_LEVELS:
        xs,zs = zip(*((x,z) for x,t,z in surface.vertices if abs(t-level) < 1e-6))
        outer_sections.append((level,max(xs)-min(xs),max(zs)-min(zs)))
    return {"rootRadius": max(abs(x) for x,_ in root), "bedHeight": bed, "socketLevel": root_station,
            "sections": [list(interpolate(outer_sections,t)) for t in (.65,1.65,2.65)],
            "padDepth": FINGER_SCULPT[name][0]/MCP_SPAN,
            "nailRadius": nail_w/(2*MCP_SPAN), "nailToTip": nail_to_tip/MCP_SPAN}


def hand_templates(collection, skin):
    palm = Surface()
    palm_rows = (
        (0, *PALM_WRIST, 0), (.13, .438, .265, .012), (.29, .478, .228, .017),
        (.48, .539, .203, -.004), (.67, .592, .189, -.010),
        (.84, .615, .175, 0), (1, .580, .123, 0),
    )

    def palm_section(t, angle):
        width, depth, offset = interpolate(palm_rows, t)
        lateral, dorsal = math.sin(angle), math.cos(angle)
        # A broad metacarpal head carries tissue across the backs of all four knuckles.
        fullness = smoothstep((t - .35) / .43)
        x = math.copysign(abs(lateral) ** (1 - .17 * fullness), lateral) * width + offset
        # Styloid prominences emerge at different longitudinal stations.
        # Fade into the shared 36-vertex wrist section at its exact origin.
        wrist_fade = smoothstep(t/.070)
        radial = .022*bump(t,.078,.063) * max(0,lateral)**5
        ulnar = .026*bump(t,.135,.083) * max(0,-lateral)**4 * bump(dorsal,.30,.64)
        x += wrist_fade * (radial-ulnar)
        # Carry the little-finger margin up from the heel without the previous
        # late outward bulge at the crown and sudden inward step at the collar.
        outer = max(0, -lateral)**5
        x -= outer * (.022*bump(t,.53,.20) - .014*bump(t,.84,.10)) * wrist_fade
        palm_face = max(0, -dorsal) ** 1.35
        hand_back = max(0, dorsal) ** 2
        blend_wrist = smoothstep((t - .09) / .24)
        thenar = (.150 * bump(t, .44, .28) * bump(x, .09+.48*t-.14*t*t, .21)
                  + .035*bump(t,.59,.18)*bump(x,.24+.26*t,.14))
        # A broad, low heel meets the more distal and mobile abductor digiti minimi.
        heel = .060*bump(t,.265,.17)*bump(x,-.28,.20)
        hypothenar = heel + .091*bump(t,.56,.29)*bump(x,-.27-.23*t,.15)
        cup = .060*bump(t,.53,.24)*bump(x,-.044+.09*t,.20)
        crease = bump(t, .70 + .38 * x - .36 * x * x, .028) * bump(x, .05, .42)
        life_line = bump(x, .19 + 1.08 * (t - .49) ** 2, .038) * bump(t, .49, .24)
        wrist_line = bump(t, .16 + .05 * x, .02) * bump(x, 0, .19)
        heads = ((-.50,.81,.034,.116), (-.167,.85,.054,.104),
                 (.167,.875,.074,.113), (.50,.86,.062,.117))
        tendons = sum(bump(x, root*(.36+.64*t), .039+.011*(1-t)) for root, *_ in heads)
        interossei = sum(bump(x, root*(.40+.60*t),.080)*bump(t, .62+root*.06,.22)
                         for root in (-1/3,0,1/3))
        venous = bump(x, -.21+.13*math.sin(5.1*t+.40),.026)*bump(t,.47,.26)
        venous += .65*bump(x,.07+.11*math.sin(6.5*t-.27),.025)*bump(t,.54,.19)
        knuckles = sum(height*bump(t, at, .12)*bump(x, root, spread)
                       for root, at, height, spread in heads)
        dorsal_relief = hand_back * (.035*bump(t,.57,.30)*bump(x,-.035,.32)
                                     + .024*bump(t,.60,.29)*tendons + .023*interossei + .007*venous + knuckles)
        palmar_relief = palm_face * (thenar + hypothenar - cup - .015 * crease - .013 * life_line)
        z = depth * math.copysign(abs(dorsal) ** (1 - .32 * fullness), dorsal)
        pads = sum(h*bump(t,at,.14)*bump(x,k,.14) for k,at,h in
                   ((-.43,.76,.031),(-.15,.81,.042),(.15,.83,.047),(.43,.79,.039)))
        z += blend_wrist * (dorsal_relief - palmar_relief - pads*palm_face)
        z += wrist_fade * (.015*bump(t,.135,.083)*outer*max(0,dorsal))
        # The commissures are oblique membranes. Their palmar lips sit farther
        # down the fingers than their dorsal roots, with a distinct slope per gap.
        stagger = sum(bump(x, at, .108) * (height - dorsal*slope)
                      for at, height, slope in ((-.326, -.006, .024), (0., .012, .018), (.326, .005, .029)))
        # A two-thousandth station grid is ~0.18 mm on the neutral palm.
        # Neighbours can then share the same pose calculation in the viewer.
        y = t + round(500*smoothstep((t - .68)/.16)*stagger)/500
        tint = 1 + blend_wrist * (palm_face * (.050 - .079 * crease - .072 * life_line)
                                  - hand_back * .055 * bump(t, .91, .11) * tendons)
        tint -= .090 * palm_face * wrist_line
        red, green, blue = toned(SKIN, tint)
        flush = palm_face*blend_wrist*(thenar+1.25*hypothenar+2.1*pads)
        vein = hand_back*venous*blend_wrist
        return (x, y, z), (red*(1+.20*flush-.052*vein), green*(1-.24*flush+.008*vein),
                           blue*(1-.15*flush+.025*vein))

    # The crown splits into four closed knuckle lobes. Each adjacent pair
    # shares the same web edge, and the thumb grows from an opening in the flank.
    sides, rows, crown_level = 36, 25, .84
    palm.add_rings(rows, sides, lambda t, a: palm_section(t * crown_level, a),
                   reverse=True, cap_start=True, fan_caps=True)

    def vertex(point, color):
        index = len(palm.vertices)
        palm.vertices.append(point)
        palm.colors.append(color)
        return index

    attachments = {}
    collars = {}

    def loft(loop, contour, count, branch):
        order = list(loop)
        for row in range(1, count):
            new = [vertex(contour(i, row / count), palm.colors[i]) for i in loop]
            for i in new:
                attachments[i] = (branch / 4, 1 - smoothstep(row / count))
            for j, a in enumerate(order):
                k = (j + 1) % len(order)
                palm.faces.append((a, order[k], new[k], new[j]))
            order = new
        collars[branch] = order

    def top(i):
        return (rows - 1) * sides + i % sides

    cuts = (-9, -3, 0, 3, 9)
    # From little to index: distal height, lateral bias and volar inset.
    web = {i: vertex((palm.vertices[top(i)][0] + shift, crown_level + height, recessed),
                     palm.colors[top(i)])
           for i, height, shift, recessed in ((-3,.025,-.003,-.015), (0,.046,.001,-.008), (3,.035,.003,-.012))}
    for finger, (a, b) in enumerate(zip(cuts, cuts[1:])):
        # Trace the top rim in its outward winding, returning along the palm.
        loop = [top(i) for i in range(b, a - 1, -1)]
        if a in web:
            loop.extend((web[a], top(18 - a)))
        loop.extend(top(18 - i) for i in range(a + 1, b))
        if b in web:
            loop.extend((top(18 - b), web[b]))
        left, right = palm.vertices[top(a)][0], palm.vertices[top(b)][0]
        center = (-.50, -1 / 6, 1 / 6, .50)[finger]
        radius = HAND_SECTIONS[DIGITS[4-finger][0]][0] / (2*MCP_SPAN)

        def knuckle(i, t):
            x, y, z = palm.vertices[i]
            angle = math.atan2((x - (left + right) / 2) / ((right - left) / 2), z / .11)
            width = radius * (1.025 - .026 * smoothstep((t - .49) / .51))
            depth = radius * (.934 - .042 * smoothstep((t - .49) / .51))
            taper = t * (1.30 - .30 * t)
            sin_a, cos_a = math.sin(angle), math.cos(angle)
            projected = radius*(.080,.15,.19,.16)[finger] * bump(t,.20,.48) * max(0,cos_a)**2
            # Preserve a progressively thinning hypothenar flank up to the
            # exact attachment. An outward bag here forms a notch in abduction.
            margin = .008 * max(0, -sin_a)**3 * math.sin(math.pi*t) if finger == 0 else 0
            return (blend(x, center + sin_a * width, taper) + margin,
                    round(500*blend(y, 1, t))/500, blend(z, cos_a * depth, taper) + projected)

        loft(loop[::-1], knuckle, 6, 4 - finger)

    # Cut a single patch out of the radial side before lofting the thenar pad.
    # The end of the branch sits inside the thumb between CMC and MCP.
    near, far, first, last = 6, 21, 4, 14
    rim = ([row * sides + first for row in range(near, far)]
           + [far * sides + i for i in range(first, last)]
           + [row * sides + last for row in range(far, near, -1)]
           + [near * sides + i for i in range(last, first, -1)])
    removed = {row * sides + i for row in range(near, far) for i in range(first, last)}
    palm.faces = [f for j, f in enumerate(palm.faces) if j not in removed]

    def thumb_lobe(i, t):
        x, y, z = palm.vertices[i]
        angle = math.atan2((y - .4725) / .264, z / .15)
        bridge = 4 * t * (1 - t)
        distal = max(0, math.sin(angle))
        pad = max(0, -math.cos(angle))
        return (blend(x, .70 - .079 * math.sin(angle), t) - .014*bridge*distal,
                blend(y, .58 + .138 * math.sin(angle), t) - .030 * bridge * distal ** 2,
                blend(z, -.028 + .144 * math.cos(angle), t) - .045 * bridge * pad * (1 - distal)
                - .017*bridge*distal*pad)

    loft(rim[::-1], thumb_lobe, 7, 0)
    assets = []
    for branch, (name, base, proximal, middle, tip) in enumerate(DIGITS):
        finger = Surface()
        thumb_pad = name == "Thumb"
        rows = (
            (-.375, .49, .39), (-.25, .83, .70), (-.125, .98, .83),
            (0, 1.04, .89), (.25, proximal, .83), (.64, .88, .76), (1, .98, .84),
            (1.31, middle, .71), (1.70, middle * .91, .66), (2, middle * .99, .70),
            (2.32, tip, .69), (2.62, tip * .95, .65), (2.80, tip * .84, .59),
            (2.90, tip * .65, .48), (2.97, tip * .39, .30), (3, .06, .06),
        ) if not thumb_pad else (
            (-.375, .41, .35), (-.25, .70, .62), (-.125, .89, .79),
            (0, .99, .87), (.26, 1.04, .91), (.63, .94, .80), (1, 1.02, .86),
            (1.29, .87, .76), (1.65, .79, .69), (2, .86, .73),
            (2.28, .85, .69), (2.57, .87, .65), (2.78, .81, .60),
            (2.90, .64, .49), (2.97, .38, .30), (3, .06, .06),
        )

        _, pad_peak, pulp_skew, knuckle, crease_offset = FINGER_SCULPT[name]
        levels = DIGIT_LEVELS

        def section(u, angle):
            t = levels[round(u*(len(levels)-1))]
            width, depth = interpolate(rows, t)
            lateral, dorsal = math.sin(angle), math.cos(angle)
            underside = max(0, -dorsal)
            top = max(0, dorsal)
            pulp = bump(t, pad_peak, .33 if thumb_pad else .29)
            pads = ((.258 if thumb_pad else .197) * pulp
                    + .142*bump(t,1.48+.045*lateral,.31) + .132*bump(t,.48-.059*lateral,.34))
            # Creases arch around the volar skin. The dorsal knuckle has broader
            # relief and two short folds, with no ring carved around the sides.
            arch = .064*lateral*lateral + crease_offset*(1 + .7*lateral)
            folds = (bump(t, .96 + arch, .065) + .74 * bump(t, 1.95 + arch, .057)
                     + .31 * bump(t, .85 + arch, .043) * bump(lateral, -.20, .63)) * underside ** 3
            wrinkle = (bump(t, .91 - arch, .037) + .62 * bump(t, 1.07 - arch, .047)
                       + .57 * bump(t, 1.93 - arch, .043)) * top ** 3
            condyles = bump(t, 1.01 + .03*lateral, .19) + .69*bump(t, 2.00 - .025*lateral, .15)
            paired = .49 + .51*bump(abs(lateral), .49, .25)
            bone = 1.48 * knuckle * condyles * top ** 2 * paired
            # Paired condyles, pulp and lateral nail folds change the silhouette
            # around the hinges and nail bed without shifting their tracked centres.
            width += .76 * knuckle * condyles * abs(lateral)**2
            # The little finger has a softer proximal transition and a narrower,
            # more eccentrically placed pad. Keep its terminal ring centred.
            if name == "Pinky":
                width += .062*bump(t, .63, .26) + .046*bump(t, 1.61, .25)
            paronychium = bump(abs(lateral), .76, .135) * bump(t, 2.62, .30) * top
            thumb_fold = .23*bump(abs(lateral),.80,.185)*bump(t,2.74,.23)*top if thumb_pad else 0
            cuticle = bump(t, 2.34 + .090*lateral*lateral + .45*crease_offset, .042) * top**2
            tint = 1 + .045*underside - .042*folds - .027*wrinkle
            tint += .042 * bump(t, 2.61, .29) * underside
            x = math.copysign(abs(lateral) ** .86, lateral) * width
            x += pulp_skew*pulp*underside**2 * smoothstep((3-t)/.19)
            free_edge = bump(t,2.87,.068)*bump(lateral,0,.62)*top**2
            z = (depth * math.copysign(abs(dorsal) ** .85, dorsal) + bone + .015*folds
                 - .017*wrinkle - pads*underside**1.7 + .101*paronychium + .089*cuticle + thumb_fold
                 + .043*free_edge)
            blush = .75*condyles*top + 1.04*bump(t,2.68,.35)*underside + .42*paronychium
            red, green, blue = toned(SKIN, tint)
            return (base*x, t, base*z), (red*(1+.017*blush), green*(1-.081*blush), blue*(1-.063*blush))

        finger.add_rings(len(levels), 20, section, reverse=True, caps=True)
        sizing = calibrate_digit(finger, name)
        assets.append(finger.object(name, skin, collection))
        assets[-1]["handFit"] = sizing
        # The terminal ring reuses the exact surface and pigment of the first
        # visible digit ring. Different tessellations meet one ring farther in.
        station = sizing["socketLevel"]
        first_vertex = 20 * levels.index(station)
        center = (4 - branch) / 3 - .5
        end = []
        for i in range(first_vertex, first_vertex + 20):
            x, _, z = finger.vertices[i]
            if thumb_pad:
                component = x / (.497 ** 2 + .868 ** 2)
                point = (.70 + .497 * component, .58 - .868 * component, -.028 + z)
            else:
                point = (center + x, 1, z)
            j = vertex(point, finger.colors[i])
            end.append(j)
            attachments[j] = (branch / 4, 0)

        def phase(i):
            x, y, z = palm.vertices[i]
            if thumb_pad:
                return math.atan2(.497 * (x - .70) - .868 * (y - .58), z + .028)
            return math.atan2(x - center, z)

        start = collars[branch]
        orientation = sum(math.sin(phase(b) - phase(a)) for a, b in zip(start, start[1:] + start[:1]))
        sign = 1 if orientation > 0 else -1
        nearest = min(end, key=lambda v: 1 - math.cos(phase(v) - phase(start[0])))
        end.sort(key=lambda v: ((phase(v) - phase(nearest)) * sign) % TAU)
        start_angles = [((phase(v) - phase(start[0])) * sign) % TAU for v in start] + [TAU]
        end_angles = [((phase(v) - phase(end[0])) * sign) % TAU for v in end] + [TAU]
        a = b = 0
        while a < len(start) or b < len(end):
            i, j = start[a % len(start)], end[b % len(end)]
            if a < len(start) and (b == len(end) or start_angles[a + 1] <= end_angles[b + 1]):
                a += 1
                palm.faces.append((i, start[a % len(start)], j))
            else:
                b += 1
                palm.faces.append((i, end[b % len(end)], j))
        palm.faces.append(tuple(end))

    palm_object = palm.object("Palm", skin, collection)
    palm_object["wristRadii"] = list(PALM_WRIST)
    uv = palm_object.data.uv_layers.new(name="Inserción de los dedos")
    for loop in palm_object.data.loops:
        uv.data[loop.index].uv = attachments.get(loop.vertex_index, (0, 1))
    return [palm_object, *assets]


def textile_pattern(path):
    """Write a periodic knit-height tile with an editable packed Blender source."""
    size = 256
    pixels = []
    for row in range(size):
        v = (row + .5) / size
        for column in range(size):
            u = (column + .5) / size
            course = v * 8
            needle = u * 8 + .27 * math.sin(TAU * course)
            loop = .47 + .17 * math.cos(TAU * needle) * math.cos(TAU * course)
            stitch = .095 * math.cos(TAU * (2 * needle + .25 * math.sin(TAU * course)))
            fibers = .024 * math.sin(TAU * (72 * u + 44 * v)) + .012 * math.cos(TAU * (96 * u - 16 * v))
            height = max(0.06, min(.94, loop + stitch + fibers))
            pixels.extend((height, height, height, 1))
    image = bpy.data.images.new("LSA · knit height · repeat", width=size, height=size, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(pixels)
    image.filepath_raw = str(path)
    image.file_format = "PNG"
    image.save()
    image.pack()
    image.use_fake_user = True
    return image


def texture_in_blender(material, image):
    """Link the packed tile for editing and renders after the web export."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    coordinates = nodes.new("ShaderNodeTexCoord")
    coordinates.location = (-730, -90)
    mapping = nodes.new("ShaderNodeVectorMath")
    mapping.operation = "SCALE"
    mapping.inputs[3].default_value = 7
    mapping.location = (-510, -90)
    textile = nodes.new("ShaderNodeTexImage")
    textile.image = image
    textile.extension = "REPEAT"
    textile.projection = "BOX"
    textile.projection_blend = .35
    textile.location = (-290, -40)
    bump_node = nodes.new("ShaderNodeBump")
    bump_node.inputs["Strength"].default_value = .23
    bump_node.inputs["Distance"].default_value = .0016
    bump_node.location = (-75, -45)
    links.new(coordinates.outputs["Generated"], mapping.inputs[0])
    links.new(mapping.outputs["Vector"], textile.inputs["Vector"])
    links.new(textile.outputs["Color"], bump_node.inputs["Height"])
    links.new(bump_node.outputs["Normal"], nodes.get("Principled BSDF").inputs["Normal"])


def editable_hand_skin(templates, skin):
    """Project the packed atlas onto rest-pose skin before sculpting the hand study."""
    image = bpy.data.images.load(str(HAND_SURFACE))
    image.name = "Palma, dorso, falanges y yemas"
    image.colorspace_settings.name = "Non-Color"
    image.pack()
    material = skin.copy()
    material.name = "Manos · piel, relieve epidérmico y pigmentación"
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Subsurface Weight"].default_value = .065
    bsdf.inputs["Subsurface Scale"].default_value = .012
    original = bsdf.inputs["Base Color"].links[0].from_socket
    mix = nodes.new("ShaderNodeMixRGB")
    mix.location = (-400, 110)
    for i, uv_name in enumerate(("Piel palmar", "Piel dorsal")):
        uv = nodes.new("ShaderNodeUVMap")
        uv.uv_map = uv_name
        uv.location = (-960, 260-i*250)
        sample = nodes.new("ShaderNodeTexImage")
        sample.image = image
        sample.location = (-740, 260-i*250)
        links.new(uv.outputs["UV"], sample.inputs["Vector"])
        links.new(sample.outputs["Color"], mix.inputs[1+i])
    dorsal = nodes.new("ShaderNodeAttribute")
    dorsal.attribute_name = "Transición dorsal"
    dorsal.location = (-690, 530)
    links.new(dorsal.outputs["Fac"], mix.inputs[0])
    # The texture is relative to the skin pigment, with 0.5 as neutral.
    balance = nodes.new("ShaderNodeVectorMath")
    balance.operation = "SCALE"
    balance.inputs["Scale"].default_value = 2
    balance.location = (-190, -70)
    links.new(mix.outputs[0], balance.inputs[0])
    shade = nodes.new("ShaderNodeMixRGB")
    shade.blend_type = "MULTIPLY"
    shade.location = (60, 210)
    weight = nodes.new("ShaderNodeAttribute")
    weight.attribute_name = "Intensidad epidérmica"
    weight.location = (-180, 440)
    links.new(weight.outputs["Fac"], shade.inputs[0])
    links.new(original, shade.inputs[1])
    links.new(balance.outputs[0], shade.inputs[2])
    links.new(shade.outputs[0], bsdf.inputs["Base Color"])
    relief = nodes.new("ShaderNodeBump")
    relief.location = (55, -100)
    relief.inputs["Distance"].default_value = .0015
    links.new(weight.outputs["Fac"], relief.inputs["Strength"])
    links.new(mix.outputs[0], relief.inputs["Height"])
    links.new(relief.outputs[0], bsdf.inputs["Normal"])
    bsdf.location = (310, 230)
    nodes.get("Material Output").location = (640, 230)
    for name, radius in [("Palm", None), *((d[0], d[1]) for d in DIGITS)]:
        data = templates[name].data
        if radius:
            radius = templates[name]["handFit"]["rootRadius"]
        data.materials[0] = material
        previous_uv = data.uv_layers.active
        front = data.uv_layers.new(name="Piel palmar")
        back = data.uv_layers.new(name="Piel dorsal")
        data.attributes.new("Transición dorsal", "FLOAT", "POINT")
        data.attributes.new("Intensidad epidérmica", "FLOAT", "POINT")
        strength = data.attributes.get("Intensidad epidérmica")
        dorsal_attr = data.attributes.get("Transición dorsal")
        socket = {loop.vertex_index: 1 - previous_uv.data[loop.index].uv.y for loop in data.loops} if not radius else {}
        for v in data.vertices:
            x, neg_z, y = v.co
            z = -neg_z
            w = radius or .14
            dorsal_attr.data[v.index].value = smoothstep(.5+z/(1.5*w))
            strength.data[v.index].value = (smoothstep((y-.025)/.20) * (1-smoothstep(socket.get(v.index, 0))) if radius is None
                                             else smoothstep((y-templates[name]["handFit"]["socketLevel"])/.29))
        for loop in data.loops:
            x, neg_z, y = data.vertices[loop.vertex_index].co
            if radius:
                u = .5 + .29*math.atan2(x, abs(neg_z)+.12*radius)
                t = (y+.375)/3.375
            else:
                u, t = (x+.57)/1.26, y
            u = .018+.964*min(1,max(0,u))
            t = .015+.97*min(1,max(0,t))
            level = (.0 if radius else .5) + .5*t
            front.data[loop.index].uv = (.5*u,level)
            back.data[loop.index].uv = (.5+.5*u,level)
        if previous_uv:
            data.uv_layers.active = previous_uv


def editable_finger_tissue(obj, points, digit, offset):
    """Independent corrective shapes for inspection, with the same rest mesh."""
    radius = (.136,.119,.122,.111,.099)[digit]
    socket = THUMB_SOCKET if digit == 0 else .125
    basis = obj.shape_key_add(name="Reposo", from_mix=False)
    for station, title in ((1,"Flexión proximal · tejido"), (2,"Flexión distal · tejido"),
                           ("volar","Apoyo · pulpejo"), ("lateral","Apoyo · borde radial"),
                           ("tip","Apoyo · extremo")):
        key = obj.shape_key_add(name=title, from_mix=False)
        for i, (x,t,z) in enumerate(points):
            dorsal, volar = max(0,z/radius), max(0,-z/radius)
            if isinstance(station, str):
                nx, nz = x/radius, z/radius
                ny = smoothstep((t-2.68)/.32)
                norm = math.sqrt(nx*nx+ny*ny+nz*nz) or 1
                contact = {"volar": (0,0,-1), "lateral": (1,0,0), "tip": (0,1,0)}[station]
                local = (nx/norm, ny/norm, nz/norm)
                facing = max(0, min(1, sum(a*b for a,b in zip(local,contact))))
                bed = smoothstep((nz-.12)/.41)*(1-smoothstep((abs(nx)-.55)/.33))
                amount = radius*smoothstep((t-2.23)/.38)*bump(t,2.72+.23*contact[1],.31)*(1-bed)
                inward = .30*amount*smoothstep((facing-.21)/.73)
                rim = .11*amount*math.exp(-((facing-.43)**2)/.057)
                dx,dy,dz = (-n*inward+rim*(p-n*facing) for p,n in zip(local,contact))
            else:
                d = t-station
                if abs(d) >= .40:
                    continue
                hinge = 1.4*math.exp(-d*d/.052)*smoothstep((t-socket)/.23)
                fold = math.exp(-((d+.045)/.105)**2)
                dx = x*.034*hinge
                dy = radius*hinge*(.080*dorsal-.115*volar)*smoothstep((t-.38)/.37)
                dz = radius*hinge*(.105*dorsal**2+.13*fold*volar)
            if dx or dy or dz:
                key.data[i].co = basis.data[i].co + offset(t, dx, dy, dz)


def editable_palm_tissue(obj, points, attachments, offset):
    """Independent sculpt controls with fixed wrist and digit socket boundaries."""
    basis = obj.shape_key_add(name="Reposo", from_mix=False)
    labels = ("Tenar · oposición", "Tenar · abducción palmar", "Tenar · abducción radial",
              "Hipotenar · talón", "Hipotenar · borde móvil", "Extensión · tendones",
              "Separación · comisura índice–medio", "Separación · comisura medio–anular",
              "Separación · comisura anular–meñique")
    keys = [obj.shape_key_add(name=label, from_mix=False) for label in labels]
    for i,(x,y,z) in enumerate(points):
        free = 1-attachments.get(i,(0,0))[1]
        if y < .045 or free <= 0:
            continue
        volar, dorsal = smoothstep(-z/.12), smoothstep(z/.11)
        opposition = volar*bump(x,.06+.28*y,.19)*bump(y,.46,.25)
        palmar = volar*bump(x,.20+.29*y,.16)*bump(y,.57,.24)
        radial = volar*bump(x,.39,.19)*bump(y,.37,.23)
        heel = volar*bump(x,-.28,.16)*bump(y,.27,.15)
        margin = bump(x,-.46,.13)*bump(y,.65,.25)
        tendons = sum(bump(x,ray*(.36+.64*y),.040) for ray in (.5,1/6,-1/6,-.5))
        deltas = [(-.047*opposition,.016*opposition,-.077*opposition),(0,0,-.066*palmar),
                  (.031*radial,0,-.045*radial),(0,0,-.022*heel),(.047*margin,0,-.063*margin),
                  (0,0,.034*dorsal*bump(y,.59,.31)*tendons)]
        for midpoint in (1/3,0,-1/3):
            web = bump(x,midpoint,.102)*bump(y,.858,.092)
            muscle = dorsal*bump(y,.63,.23)*bump(x,midpoint*(.32+.68*y),.095)
            lip = math.copysign(smoothstep((abs(z)-.008)/.082)*min(1,abs(z)/.070),z)
            deltas.append((0,-.047*web,.030*muscle-.017*web*lip))
        for key,delta in zip(keys,deltas):
            key.data[i].co = basis.data[i].co + offset(*(d*free for d in delta))


def hand_study(templates):
    """Arrange the editable source meshes into palmar and dorsal studies."""
    scene = bpy.data.scenes.new("Estudio LSA · manos")
    scene.world = bpy.data.worlds.new("Estudio · manos")
    scene.world.color = (.28, .28, .28)
    scene["runtime_units"] = "Palma en anchos propios y un tramo por articulación observada de cada dedo."
    z_axis = Vector((0, 0, 1))
    # Neutral study in mm. L02 (wrist crease to middle fingertip) and
    # L14–L18 (dorsal digit lengths) set the span of the extended hand.
    # MCP stagger, relaxed directions and the unmeasured internal divisions
    # are posing choices. Recorded hands always use their own joint centres.
    neutral = (
        ((21, 30, -3), (40, 51, -10), (.65, .77, -.09), 53.4, (.53, .47)),
        ((31, 85, 0), None, (.070, 1, -.06), 80.0, (.46, .28, .26)),
        ((10, 87.3, 2), None, (.008, 1, -.06), 90.7, (.46, .29, .25)),
        ((-11, 82, 1), None, (-.065, 1, -.09), 86.3, (.46, .29, .25)),
        ((31-math.sqrt(MCP_SPAN**2-12**2), 73, 0), None, (-.15, 1, -.12), 66.8, (.46, .28, .26)),
    )
    landmarks = []
    for base, mcp, direction, length, fractions in neutral:
        track = [Vector(base)]
        if mcp:
            track.append(Vector(mcp))
        axis = Vector(direction).normalized()
        for fraction in fractions:
            track.append(track[-1]+axis*(length*fraction))
        landmarks.append([tuple(p/MCP_SPAN) for p in track])
    heads = [Vector(row[0]) for row in landmarks[1:]]
    along = heads[1].normalized()
    gaps = [b-a for a,b in zip(heads,heads[1:])]
    chord = heads[-1]-heads[0]
    arc = sum((v-along*v.dot(along)).length for v in gaps)
    palm_width = max(chord.length * min(1.14, arc/(chord-along*chord.dot(along)).length), heads[1].length*.63)

    def add_surface(source, collection, combine, transform=lambda point: point, root_start=None, seams=None,
                    nail_profile=None, tissue=None):
        obj = source.copy()
        obj.data = source.data.copy()
        collection.objects.link(obj)
        if root_start is not None:
            import bmesh
            mesh = bmesh.new()
            mesh.from_mesh(obj.data)
            bmesh.ops.delete(mesh, geom=[v for v in mesh.verts if v.co.z < root_start], context="VERTS")
            mesh.to_mesh(obj.data)
            mesh.free()
        fits = {}
        if source == templates["Palm"]:
            uv = source.data.uv_layers.active.data
            fits = {loop.vertex_index: (round(uv[loop.index].uv.x * 4), 1 - uv[loop.index].uv.y)
                    for loop in source.data.loops}
        rest_points = []
        for vert in obj.data.vertices:
            x, z, y = vert.co
            if root_start is not None and abs(y - root_start) < .00001:
                seams.append((obj, vert.index))
            point = Vector((x, y, -z))
            if tissue or fits:
                rest_points.append(point)
            if nail_profile:
                dye = nail_pigment(x, y, *nail_profile[-2:])
                obj.data.color_attributes["Pigment"].data[vert.index].color = (*dye, 1.)
                point = nail_shape(point, nail_profile)
            placed = transform(point, *fits.get(vert.index, (0, 0))) if fits else transform(point)
            vert.co = coordinate(*combine(placed))
        obj.data.update()
        if tissue:
            editable_finger_tissue(obj, rest_points, *tissue)
        if fits:
            origin = Vector(coordinate(*combine(Vector((0,0,0)))))
            def palm_offset(dx,dy,dz):
                return Vector(coordinate(*combine(Vector((dx,dy,dz))*palm_width)))-origin
            editable_palm_tissue(obj, rest_points, fits, palm_offset)
            # The canonical palm is closed for inspection and for missing digits
            # in the viewer. Its cap must not contribute a flat end normal to a
            # seam where the editable study's digit begins at the same vertices.
            vertex_normals = [v.normal.copy() for v in obj.data.vertices]
            for i, (digit, weight) in fits.items():
                if weight < .50:
                    continue
                position = obj.data.vertices[i].co
                shaft = min(seams[digit], key=lambda pair: (pair[0].data.vertices[pair[1]].co - position).length_squared)
                shaft_normal = shaft[0].data.vertices[shaft[1]].normal
                vertex_normals[i] = vertex_normals[i].lerp(shaft_normal, smoothstep((weight - .50) / .50)).normalized()
            obj.data.normals_split_custom_set_from_vertices(vertex_normals)

    for name, offset, angle in (("Dorso", -1.30, -.35), ("Palma", 1.30, math.pi - .35)):
        collection = bpy.data.collections.new(name)
        scene.collection.children.link(collection)
        cosine, sine = math.cos(angle), math.sin(angle)

        def place(point):
            x, y, z = point
            return offset + x * cosine + z * sine, y, z * cosine - x * sine

        sockets = []
        seams = []
        for finger, ((digit, base, *_), points, profile) in enumerate(zip(DIGITS, landmarks, NAIL_PROFILES, strict=True)):
            track = tuple(Vector(point) for point in points)

            def at(t):
                if t < 0:
                    if digit == "Thumb":
                        return track[0].lerp(Vector((.17, .42, 0)), min(1, -t / .375))
                    base_from_wrist = track[0].normalized() * (track[1] - track[0]).length
                    return track[0] + base_from_wrist * t
                segment = min(int(t), 2)
                return track[segment].lerp(track[segment + 1], t - segment)

            shafts = [(at(b) - at(a)).normalized() for a, b in ((-.375, 0), (0, 1), (1, 2), (2, 3))]
            initial = (shafts[1].rotation_difference(shafts[0]) @ study_thumb_dorsal(track, z_axis)
                       if digit == "Thumb" else z_axis)
            carried = [(initial - shafts[0] * initial.dot(shafts[0])).normalized()]
            for a, b in zip(shafts, shafts[1:]):
                carried.append(a.rotation_difference(b) @ carried[-1])
            sections = {}

            def cross_section(t):
                if t not in sections:
                    tangent = (at(min(3, t + .15)) - at(max(-.375, t - .15))).normalized()
                    segment = 0 if t < 0 else min(int(t) + 1, 3)
                    dorsal = shafts[segment].rotation_difference(tangent) @ carried[segment]
                    sections[t] = tangent.cross(dorsal).normalized(), dorsal, tangent
                return sections[t]

            def digit_pose(point):
                across, dorsal, _ = cross_section(point.y)
                return at(point.y) + (across * point.x + dorsal * point.z) * palm_width

            def tissue_offset(level, dx, dy, dz):
                across, dorsal, tangent = cross_section(level)
                delta = (across*dx + tangent*dy + dorsal*dz)*palm_width
                return Vector(coordinate(delta.x*cosine + delta.z*sine, delta.y,
                                         delta.z*cosine - delta.x*sine))

            def nail_pose(point):
                across, dorsal, tangent = cross_section(2.625)
                length = (track[-1] - track[-2]).length
                fit = templates[digit]["handFit"]
                # A short natural nail ends just inside the observed fingertip.
                setback = min(.10*length, .020*palm_width)
                reach = min(.73*length, max(.42*length, fit["nailToTip"]*palm_width-setback))
                shift = min(.075*length, max(-.075*length, .375*length-setback-reach/2))
                return (at(2.625) + across * (point.x * palm_width * fit["nailRadius"])
                        + dorsal * (palm_width * (fit["bedHeight"] + (point.z*.25-.018)*fit["rootRadius"]))
                        + tangent * (shift+point.y*reach/2))

            socket_level = templates[digit]["handFit"]["socketLevel"]
            sockets.append((at(socket_level), *cross_section(socket_level)))
            seams.append([])
            add_surface(templates[digit], collection, place, digit_pose, socket_level, seams[-1],
                        tissue=(finger, tissue_offset))
            add_surface(templates["Nail"], collection, place, nail_pose, nail_profile=profile)
        add_surface(templates["Palm"], collection, place, study_palm_pose(landmarks, sockets, palm_width), seams=seams)

    # Add the same controls to the hidden canonical templates after copying
    # the studies. Their longitudinal coordinate is in segments, the radial
    # coordinates in palm widths.
    for finger, ((name, *_), points) in enumerate(zip(DIGITS, landmarks, strict=True)):
        obj = templates[name]
        lengths = [(Vector(b)-Vector(a)).length for a,b in zip(points,points[1:])]
        local = [(v.co.x,v.co.z,-v.co.y) for v in obj.data.vertices]

        def canonical_offset(level, dx, dy, dz):
            return Vector(coordinate(dx, dy*palm_width/lengths[min(2,max(0,int(level)))], dz))

        editable_finger_tissue(obj, local, finger, canonical_offset)

    palm = templates["Palm"]
    uv = palm.data.uv_layers.active.data
    fits = {loop.vertex_index: (round(uv[loop.index].uv.x*4),1-uv[loop.index].uv.y)
            for loop in palm.data.loops}
    editable_palm_tissue(palm, [(v.co.x,v.co.z,-v.co.y) for v in palm.data.vertices], fits,
                         lambda dx,dy,dz: Vector(coordinate(dx,dy,dz)))

    target = Vector(coordinate(0, 1.37, 0))
    camera_data = bpy.data.cameras.new("Encuadre de manos")
    camera = bpy.data.objects.new("Cámara · manos", camera_data)
    scene.collection.objects.link(camera)
    camera.location = coordinate(0, 1.20, 6)
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = 4.60
    scene.camera = camera
    for name, location, power, size in (
        ("Principal", (-3, 4, 4), 490, 4.0),
        ("Relleno", (2, 1, 4), 170, 3.0),
        ("Contorno", (2.6, 4, -2), 360, 2.5),
    ):
        light = bpy.data.lights.new(name, "AREA")
        obj = bpy.data.objects.new(name, light)
        scene.collection.objects.link(obj)
        obj.location = coordinate(*location)
        obj.rotation_euler = (target - obj.location).to_track_quat("-Z", "Y").to_euler()
        light.energy, light.size = power, size
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.view_settings.exposure = -.43
    scene.render.resolution_x, scene.render.resolution_y = 1050, 780
    return scene


def articulation_study(scene, templates):
    """Add an editable Blender study of the collar and bent arm joints."""
    collection = bpy.data.collections.new("Estudio de pose · mallas y armadura")
    scene.collection.children.link(collection)
    sketch = (
        ("L", ((-.50, .99, 0.0), (-.76, .60, .065), (-.93, 1.02, .15))),
        ("R", ((.50, .99, 0.0), (.80, .66, .065), (.66, 1.10, .22))),
    )
    armature = bpy.data.armatures.new("Clavículas, hombros y antebrazos")
    rig = bpy.data.objects.new("Controles corporales", armature)
    collection.objects.link(rig)
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    rig.show_in_front = True
    bpy.context.view_layer.objects.active = rig

    bpy.ops.object.mode_set(mode="EDIT")
    chest = armature.edit_bones.new("Tórax")
    chest.head, chest.tail = coordinate(0, .31, 0), coordinate(0, 1.02, 0)
    cervical = armature.edit_bones.new("Cervical")
    cervical.head, cervical.tail = coordinate(0, 1.08, -.052), coordinate(.022, 1.35, -.076)
    cervical.parent = chest
    for side, (shoulder, elbow, wrist) in sketch:
        clavicle = armature.edit_bones.new(f"Clavícula.{side}")
        clavicle.head, clavicle.tail = coordinate(0, 1.06, 0), coordinate(*shoulder)
        clavicle.parent = chest
        upper = armature.edit_bones.new(f"Brazo.{side}")
        upper.head, upper.tail = coordinate(*shoulder), coordinate(*elbow)
        upper.parent = clavicle
        upper.use_connect = True
        lower = armature.edit_bones.new(f"Antebrazo.{side}")
        lower.head, lower.tail = coordinate(*elbow), coordinate(*wrist)
        lower.parent = upper
        lower.use_connect = True
    bpy.ops.object.mode_set(mode="OBJECT")

    def pose_mesh(template, name, fit, weights):
        obj = bpy.data.objects.new(name, template.data.copy())
        collection.objects.link(obj)
        groups = {}
        for vertex in obj.data.vertices:
            x, minus_z, t = vertex.co
            vertex.co = coordinate(*fit(x, t, -minus_z))
            for region, strength in weights(t):
                if strength > 0:
                    if region not in groups:
                        groups[region] = obj.vertex_groups.new(name=region)
                    groups[region].add([vertex.index], strength, "REPLACE")
        modifier = obj.modifiers.new("Deformación por articulaciones", "ARMATURE")
        modifier.object = rig
        modifier.use_deform_preserve_volume = True
        obj.data.update()
        return obj

    def trunk_pose(x, t, z):
        y = blend(1.12, .99, t / .15) if t <= .15 else blend(.99, .23, (t - .15) / .85)
        return x, y, z

    pose_mesh(templates["Torso"], "Camiseta · tórax", trunk_pose, lambda t: [("Tórax", 1)])
    pose_mesh(templates["Neck"], "Cuello · volumen anterior", lambda x, t, z:
              (x + .022 * t, blend(1.08, 1.35, t), z - .052 - .024 * t),
              lambda t: [("Cervical", t), ("Tórax", 1 - t)])

    for side, coordinates in sketch:
        chain = [Vector(point) for point in coordinates]

        def arm_pose(x, t, z):
            index = 0 if t <= 1 else 1
            u = t - index
            a, b, c = chain
            start, end = (a, b) if index == 0 else (b, c)
            delta = end - start
            tangent_start = delta if index == 0 else (c - a).normalized() * delta.length
            tangent_end = (c - a).normalized() * delta.length if index == 0 else delta
            h01 = u * u * (3 - 2 * u)
            center = start.lerp(end, h01) + tangent_start * (u * (1 - u) ** 2) + tangent_end * (u * u * (u - 1))
            direction = delta * (6 * u * (1 - u)) + tangent_start * (3 * u * u - 4 * u + 1)
            direction += tangent_end * (3 * u * u - 2 * u)
            direction.normalize()
            forward = Vector((0, 0, 1))
            forward = (forward - direction * direction.dot(forward)).normalized()
            across = direction.cross(forward).normalized()
            return center + across * x + forward * z

        def arm_weights(t):
            factor = smoothstep((t - .81) / .38)
            return [(f"Brazo.{side}", 1 - factor), (f"Antebrazo.{side}", factor)]

        pose_mesh(templates["Arm"], f"Brazo anatómico · {side}", arm_pose, arm_weights)
        pose_mesh(templates["Sleeve"], f"Manga · {side}", arm_pose, arm_weights)

    camera_data = bpy.data.cameras.new("Encuadre para el estudio de codos")
    camera = bpy.data.objects.new("Cámara · anatomía", camera_data)
    collection.objects.link(camera)
    camera.location = coordinate(1.07, 1.40, 3.65)
    target = Vector(coordinate(0, .76, 0))
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = 2.26
    scene.camera = camera
    scene.world = bpy.data.worlds.new("Estudio · fondo azul")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get("Background").inputs["Color"].default_value = (.045, .069, .094, 1)
    scene.world.node_tree.nodes.get("Background").inputs["Strength"].default_value = .45
    for name, position, power, size in (
        ("Principal", (-2.65, 3.20, 3.25), 390, 3.1),
        ("Relleno", (2.35, 1.8, 2.35), 105, 2.4),
        ("Contorno", (0.9, 2.4, -2.4), 310, 2.7),
    ):
        data = bpy.data.lights.new(name, "AREA")
        obj = bpy.data.objects.new(name, data)
        collection.objects.link(obj)
        obj.location = coordinate(*position)
        obj.rotation_euler = (target - obj.location).to_track_quat("-Z", "Y").to_euler()
        data.energy = power
        data.shape = "DISK"
        data.size = size
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 900
    scene.render.resolution_y = 780
    scene.render.resolution_percentage = 100
    rig.select_set(False)
    bpy.context.view_layer.objects.active = None
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                space = area.spaces.active
                space.region_3d.view_perspective = "CAMERA"
                space.overlay.show_overlays = False


def pack_avatar_glb(path: Path):
    """Pack display attributes; keep the authored positions and joint levels bit-for-bit."""
    import numpy as np

    raw = path.read_bytes()
    json_size = struct.unpack_from("<I", raw, 12)[0]
    scene = json.loads(raw[20:20 + json_size])
    # The editable exposes named rows. In glTF they follow the same digit
    # ordering as the instance IDs so the shader can index them directly.
    nail = next(node for node in scene["nodes"] if node.get("name") == "Nail")
    profiles = nail["extras"]["nailProfiles"]
    nail["extras"]["nailProfiles"] = [profiles[digit[0]] for digit in DIGITS]
    binary = memoryview(raw)[28 + json_size:]
    views, accessors = scene["bufferViews"], scene["accessors"]
    encoded = {}
    # Each Blender primitive has separate, contiguous attribute views.
    for mesh in scene["meshes"]:
        for primitive in mesh["primitives"]:
            for attribute in ("NORMAL", "COLOR_0"):
                acc = accessors[primitive["attributes"][attribute]]
                index = acc["bufferView"]
                if index in encoded:
                    continue
                view = views[index]
                if (acc["componentType"], acc["type"], view.get("byteStride", 12)) != (5126, "VEC3", 12) or (
                    acc.get("byteOffset", 0) != 0 or view["byteLength"] != acc["count"] * 12
                ):
                    raise ValueError(f"Unexpected Blender layout for {attribute} on {mesh['name']}")
                samples = np.frombuffer(binary, "<f4", count=acc["count"] * 3,
                                        offset=view.get("byteOffset", 0)).reshape(-1, 3)
                if attribute == "NORMAL":
                    # Pad VEC3 to four-byte alignment, as required by glTF for vertex data.
                    packed = np.zeros((len(samples), 4), dtype="<i2")
                    packed[:, :3] = np.rint(np.clip(samples, -1, 1) * 32767)
                    acc["componentType"] = 5122
                    view["byteStride"] = 8
                else:
                    # More precision in dark hair preserves small pigment changes across locks.
                    dark = mesh["name"].startswith("Hair")
                    maximum = 65535 if dark else 255
                    packed = np.full((len(samples), 4), maximum, dtype="<u2" if dark else "u1")
                    packed[:, :3] = np.rint(np.clip(samples, 0, 1) * maximum)
                    acc.update(type="VEC4", componentType=5123 if dark else 5121)
                    view["byteStride"] = packed.strides[0]
                acc["normalized"] = True
                encoded[index] = packed.tobytes()

    payload = bytearray()
    for index, view in enumerate(views):
        offset, length = view.get("byteOffset", 0), view["byteLength"]
        chunk = encoded[index] if index in encoded else binary[offset:offset + length]
        payload.extend(bytes(-len(payload) % 4))
        view.update(byteOffset=len(payload), byteLength=len(chunk))
        payload.extend(chunk)
    # The live rig projects both sides of this atlas in rest space. A single
    # standard glTF image keeps the mobile viewer and the editable in sync.
    pigment = HAND_SURFACE.read_bytes()
    payload.extend(bytes(-len(payload) % 4))
    image_view = len(views)
    views.append({"buffer": 0, "byteOffset": len(payload), "byteLength": len(pigment)})
    payload.extend(pigment)
    images = scene.setdefault("images", [])
    images.append({"name": "Hand surface", "bufferView": image_view, "mimeType": "image/jpeg"})
    textures = scene.setdefault("textures", [])
    textures.append({"source": len(images)-1})
    scene["asset"].setdefault("extras", {})["handSurfaceTexture"] = len(textures)-1
    scene["buffers"][0]["byteLength"] = len(payload)
    payload.extend(bytes(-len(payload) % 4))
    for key in ("extensionsUsed", "extensionsRequired"):
        if "KHR_mesh_quantization" not in scene.setdefault(key, []):
            scene[key].append("KHR_mesh_quantization")
    manifest = json.dumps(scene, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    manifest += b" " * (-len(manifest) % 4)
    path.write_bytes(struct.pack("<4sIIII", b"glTF", 2, 28 + len(manifest) + len(payload), len(manifest), 0x4E4F534A)
                     + manifest + struct.pack("<I4s", len(payload), b"BIN\x00") + payload)


def build(output: Path, blend_file: Path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    scene = bpy.context.scene
    scene.name = "Estudio LSA · anatomía y superficie"
    collection = bpy.data.collections.new("Mallas canónicas · pivotes GLB")
    scene.collection.children.link(collection)
    skin = color_material("Piel · pigmentación anatómica", .61, .08)
    cloth = color_material("Punto · color editorial", .86)
    hair = color_material("Cabello · fibras castañas", .52, .12)
    glass = color_material("Iris · limbo y fibras radiales", .34, .22)
    keratin = color_material("Uña · queratina", .43, .24)
    image = textile_pattern(output / "knit-blender.png")
    assets = body_templates(collection, skin, cloth)
    assets += [hair_sculpt(collection, hair), outer_ear(collection, skin),
               iris_lens(collection, glass), eyebrow(collection, hair), nail_plate(collection, keratin)]
    assets += hand_templates(collection, skin)
    scene["motion_basis"] = "Anclas MediaPipe. La deformación conserva las estaciones articulares observadas."
    scene["runtime_units"] = "Cuerpo en anchos de hombros y manos en anchos de palma. Eje Y longitudinal."
    scene["fabric_height"] = image.name
    scene["hand_reference"] = "Makiko Kouchi (2012), AIST Japanese hand dimensions. https://www.airc.aist.go.jp/dhrt/hand/index.html"
    for obj in assets:
        obj.select_set(True)
    active = assets[0]
    bpy.context.view_layer.objects.active = active
    bpy.ops.export_scene.gltf(
        filepath=str(output / "avatar-blender.glb"), export_format="GLB", use_selection=True,
        export_normals=True, export_vertex_color="MATERIAL", export_animations=False, export_extras=True,
        export_cameras=False, export_lights=False,
    )
    pack_avatar_glb(output / "avatar-blender.glb")
    texture_in_blender(cloth, image)
    templates = {obj.name: obj for obj in assets}
    editable_hand_skin(templates, skin)
    articulation_study(scene, templates)
    hands = hand_study(templates)
    collection.hide_viewport = True
    collection.hide_render = True
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_file), compress=True)
    counts = {obj.name: {"vertices": len(obj.data.vertices), "faces": len(obj.data.polygons)} for obj in assets}
    print("LSA_ASSETS " + json.dumps({"blender": bpy.app.version_string, "meshes": counts}, ensure_ascii=True))
    return hands


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--asset-dir", type=Path, required=True)
    args.add_argument("--blend", type=Path, required=True)
    args.add_argument("--render", type=Path)
    args.add_argument("--render-hands", type=Path)
    values = args.parse_args(sys.argv[sys.argv.index("--") + 1:])
    output, blend_file = values.asset_dir.resolve(), values.blend.resolve()
    output.mkdir(parents=True, exist_ok=True)
    blend_file.parent.mkdir(parents=True, exist_ok=True)
    hands = build(output, blend_file)
    primary = bpy.context.scene
    for scene, path in ((primary, values.render), (hands, values.render_hands)):
        if path is None:
            continue
        image = path.resolve()
        image.parent.mkdir(parents=True, exist_ok=True)
        scene.render.filepath = str(image)
        bpy.ops.render.render(scene=scene.name, write_still=True)


if __name__ == "__main__":
    main()
