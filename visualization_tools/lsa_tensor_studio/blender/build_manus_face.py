"""Bake rest-space facial actions on the two native MANUS sculpts (metres)."""
import hashlib
import json
import struct

import numpy as np

from build_manus_surface import ASSETS, read_meshes, smooth, sparse_channels


def falloff(distance, radius):
    return np.maximum(0, 1-(distance/radius)**2)**2


def profile(points, query, quantile=.5):
    """Sample each model's curved brow or lash strip across its width."""
    x = np.abs(points[:, 0])
    bins = np.linspace(x.min(), x.max(), 10)
    center, height, depth = [], [], []
    for lo, hi in zip(bins[:-1], bins[1:]):
        selected = (x >= lo) & (x <= hi)
        if selected.any():
            center.append(np.median(x[selected]))
            height.append(np.quantile(points[selected, 1], quantile))
            depth.append(np.median(points[selected, 2]))
    return np.interp(query, center, height), np.interp(query, center, depth)


def brow_shapes(p, brows, add):
    x, y, z = p.T
    across = np.abs(x)
    heights, depths = profile(brows, across)
    inner, outer = np.abs(brows[:, 0]).min(), np.abs(brows[:, 0]).max()
    span = outer-inner
    u = (across-inner)/span
    strip = (smooth(u, -.32, .1)*(1-smooth(u, .9, 1.33)) *
             falloff(y-heights, .019)*smooth(z-depths, -.014, -.003))
    tail = smooth(u, .16, .81)
    for side, sign in (("Left", 1), ("Right", -1)):
        w = strip*smooth(sign*x, -.004, .006)
        for name, mask, direction in [
                ("browInnerUp", 1-tail, (-.0004*sign, .0072, .0007)),
                ("browOuterUp", tail, (.0006*sign, .0075, -.0003)),
                ("browDown", 1-.55*tail, (-.0024*sign, -.0058, .0013))]:
            add(name+side, (w*mask)[:, None]*direction)


def eyelid_shapes(p, lashes, lash_blink, is_lash, add):
    x, y, z = p.T
    across = np.abs(x)
    # Measure the two margins on the lash strips. Reversing the narrow native
    # blink displacements would fold the crease above the upper lid.
    is_upper = lash_blink[:, 1] < -.0008
    ymin, zmin = profile(lashes[~is_upper], across, .87)
    ymax, zmax = profile(lashes[is_upper], across, .13)
    lo, hi = np.abs(lashes[:, 0]).min(), np.abs(lashes[:, 0]).max()
    span = falloff((across-(lo+hi)/2)/((hi-lo)/2), 1.05)
    if is_lash:
        upper = smooth(-lash_blink[:, 1], .0001, .00085)
        lower = 1-upper
    else:
        split = smooth(y-(ymin+ymax)/2, -.0031, .0031)
        lower = (1-split)*falloff(y-ymin, .014)*smooth(z-zmin, -.014, -.004)
        upper = split*falloff(y-ymax, .012)*smooth(z-zmax, -.014, -.004)
    for side, sign in (("Left", 1), ("Right", -1)):
        hemi = (sign*x > 0)*span
        for key, dy, dz in [
                ("eyeWide", .00325*upper-.00115*lower, -.00042*upper),
                ("eyeSquint", -.00155*upper+.0030*lower, .00075*lower)]:
            add(key+side, np.column_stack([x*0, dy*hemi, dz*hemi]))


def mouth_shapes(p, smile, jaw, add):
    x, y, z = p.T
    amplitude = np.linalg.norm(smile, axis=1)
    corner = np.median(p[(amplitude > amplitude.max()*.63) & (x > 0)], axis=0)
    width, cy, cz = corner
    # Both MANUS meshes share these midline topology landmarks on opposing
    # mucosal margins. Their coordinates and jaw weights differ by sculpt.
    assert np.max(np.abs(x[[474, 493]])) < .0001 and jaw[474] < .1 and jaw[493] > .7
    seam = (p[474]+p[493])/2
    u = np.abs(x)/width
    rim = seam[1]+(cy-seam[1])*np.clip(u, 0, 1)**2
    depth = seam[2]+(cz-seam[2])*np.clip(u, 0, 1.4)**1.5
    front = smooth(z-depth, -.014, -.003)
    lip = front*(1-smooth(u, .83, 1.62))*falloff(y-rim, .021)
    # Bone ownership separates touching lip edges that overlap in Y and Z.
    lower = smooth(jaw, .07, .68)
    upper = 1-lower
    zero = np.zeros(len(p))
    def shape(name, dx, dy, dz):
        add(name, np.column_stack([zero+dx, zero+dy, zero+dz]))
    aperture = (upper*.0028-lower*.0039)*(1-smooth(u, .55, 1.08))
    shape("mouthFunnel", -.20*x*lip, aperture*lip, .0054*lip)
    shape("mouthPucker", -.31*x*lip, -.15*(y-rim)*lip, .0080*lip)
    shape("mouthClose", 0, (.00038*lower-.00012*upper)*lip, .00072*lip)
    shape("mouthLeft", .0075*lip, 0, 0)
    shape("mouthRight", -.0075*lip, 0, 0)
    for side, sign in (("Left", 1), ("Right", -1)):
        half = smooth(sign*x, -.0045, .0045)
        w = lip*half
        # A raised/lowered half-lip reaches the centre, tapering at the opposite half.
        medial = 1-smooth(u, .57, 1.04)
        shape("mouthUpperUp"+side, sign*.0008*w*upper*medial, .0072*w*upper*medial, .0020*w*upper*medial)
        shape("mouthLowerDown"+side, sign*.0010*w*lower*medial, -.0076*w*lower*medial, -.0010*w*lower*medial)
        shape("mouthPress"+side, 0, -.26*(y-rim)*w, -.0018*w)
        commissure = front*falloff(sign*x-width, .020)*falloff(y-cy, .019)
        shape("mouthStretch"+side, sign*.0085*commissure, 0, -.0018*commissure)
        shape("mouthFrown"+side, -sign*.0013*commissure, -.0074*commissure, .0006*commissure)
    cheek = (falloff(np.abs(x)-width*1.66, .028)*falloff(y-cy-.016, .032) *
             smooth(z-cz, -.036, -.009))
    shape("cheekPuff", np.sign(x)*.0060*cheek, .0006*cheek, .0067*cheek)
    nose = (np.abs(x) < .004) & (y > cy+.019) & (y < cy+.059)
    tip = p[np.flatnonzero(nose)[np.argmax(z[nose])]]
    for side, sign in (("Left", 1), ("Right", -1)):
        wing = (falloff(sign*x-.011, .012)*falloff(y-tip[1]+.003, .015) *
                smooth(z-tip[2], -.024, -.009))
        shape("noseSneer"+side, sign*.0016*wing, .0036*wing, .0017*wing)


def bake(path):
    raw, gltf, get = read_meshes(path)
    nodes = {node["name"]: node for node in gltf["nodes"]}
    primitives = {key: gltf["meshes"][nodes[key]["mesh"]]["primitives"][0]
                  for key in ("Piel", "Cejas", "Pestañas")}
    positions = {k: get(pr["attributes"]["POSITION"]).astype(float) for k, pr in primitives.items()}
    def morph(key, name):
        mesh = gltf["meshes"][nodes[key]["mesh"]]
        target = primitives[key]["targets"][mesh["extras"]["targetNames"].index(name)]
        return get(target["POSITION"])
    lashes = positions["Pestañas"]
    lash_blink = morph("Pestañas", "blink")
    sections, packed = [], []
    for key, pr in primitives.items():
        p = positions[key]
        names, records, add = sparse_channels(p, get(pr["indices"]).reshape(-1, 3), .000010, .0015)
        if key != "Pestañas":
            brow_shapes(p, positions["Cejas"], add)
        eyelid_shapes(p, lashes, lash_blink, key == "Pestañas", add)
        if key == "Piel":
            joints = [gltf["nodes"][j]["name"] for j in gltf["skins"][nodes[key]["skin"]]["joints"]]
            weights = get(pr["attributes"]["WEIGHTS_0"])
            jaw = (weights*(get(pr["attributes"]["JOINTS_0"]) == joints.index("jaw"))).sum(1)
            mouth_shapes(p, morph(key, "smile"), jaw, add)
        sections.append(dict(mesh=key, vertices=len(p), channels=names))
        packed.extend(records)
    header = json.dumps(dict(version=2, source=hashlib.sha256(raw).hexdigest(), meshes=sections),
                        separators=(",", ":")).encode()
    header += b" " * (-len(header)%4)
    out = path.with_suffix(".face.bin")
    out.write_bytes(struct.pack("<I", len(header))+header+b"".join(packed))
    print(out.name, out.stat().st_size)


if __name__ == "__main__":
    for name in ("avatar.glb", "avatar-female.glb"):
        bake(ASSETS/name)
