"""Derived display poses. Lengths and distances are in units of source image height.

The input masks, XY and detector coordinates stay in the point package. Computations
run over a continuous take so a seek, pause and sequential playback agree exactly.
"""

from __future__ import annotations

import warnings
from dataclasses import dataclass
from collections import deque

import numpy as np

# The 5x4 chains start at the CMC/MCP and end at the fingertip.
ROOTS = np.array([1, 5, 9, 13, 17])
KNUCKLES = np.array([5, 9, 13, 17])
# Unitless generic lengths used only when too few usable segments are available.
DEFAULT_LENGTH = np.array([[.56, .45, .37], [.64, .40, .32], [.69, .45, .34],
                           [.65, .42, .33], [.51, .32, .29]])
# Diameter at the IP/PIP and distal pad, relative to the authored MCP span.
JOINT_DIAM = np.array([19.1, 17.2, 17.3, 16.2, 14.3]) / 64.05
PAD_DIAM = np.array([16.6, 13.3, 14.4, 13.8, 11.4]) / 64.05
# Cheek and chin patches, in the source face tessellation's index space.
FACE_PATCHES = np.array([[234, 205, 132], [454, 361, 425], [175, 199, 152]])
SURFACES = ('cheek-right', 'cheek-left', 'chin', 'chest', 'chest')


def norm(a):
    return np.linalg.norm(a, axis=-1)


def unit(a):
    return a / np.maximum(norm(a)[..., None], 1e-9)


def median(a, axis=0):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(a, axis=axis)


def scale_to_image(xy, world, links):
    a, b = np.asarray(links).T
    w = world[..., a, :] - world[..., b, :]
    screen = norm(w[..., :2])
    ratios = norm(xy[..., a, :] - xy[..., b, :]) / np.maximum(screen, 1e-9)
    ratios[(screen < .0001) | (screen < .25 * norm(w))] = np.nan
    # Match the upper median used by the existing scene projector.
    count = np.isfinite(ratios).sum(-1)
    choice = np.take_along_axis(np.sort(ratios), (count // 2)[..., None], axis=-1)[..., 0]
    return np.where(count, choice, np.nan)


def project_chunk(data, appearance=None):
    xyz = np.where(data['native_valid'] & data['point_usable'][..., None], data['native_xyz'], np.nan)
    n = len(xyz)
    size = data['image_size']
    sar = data.get('sample_aspect_num', np.ones(n)) / np.maximum(1, data.get('sample_aspect_den', np.ones(n)))
    aspect = size[:, 0] * sar / size[:, 1]
    xy = xyz[..., :2].astype(float)
    xy[..., 0] = (xy[..., 0] - .5) * aspect[:, None]
    xy[..., 1] = .5 - xy[..., 1]
    roi = data.get('roi_xyxy', np.zeros((n, 4), dtype=int))
    depth_scale = np.where(roi[:, 2] > roi[:, 0], (roi[:, 2] - roi[:, 0]) * sar / size[:, 1], aspect)

    def world(key, shape, mask):
        if key + '_world_xyz' not in data:
            return np.full(shape, np.nan)
        return np.where(data[key + '_world_valid'] & mask[..., None], data[key + '_world_xyz'], np.nan)

    body = world('pose', (n, 33, 3), data['point_usable'][:, :33])
    metric = scale_to_image(xy[:, :33], body, [[11, 12], [11, 13], [12, 14]])
    origin = median(body[:, [11, 12], 2], 1)
    bz = (origin[:, None] - body[..., 2]) * metric[:, None]
    body_origin = np.nan_to_num(median(xyz[:, [11, 12], 2], 1))
    fallback = np.nan_to_num((body_origin[:, None] - xyz[:, :33, 2]) * depth_scale[:, None] * .42)
    bz = np.where(np.isfinite(bz), bz, fallback)
    pose = np.dstack((xy[:, :33], bz))
    wrists = pose[:, 15:17].copy()

    hxy = xy[:, 511:].reshape(n, 2, 21, 2)
    usable = data['point_usable'][:, 511:].reshape(n, 2, 21)
    hw = world('hand', (n, 2, 21, 3), usable)
    metric = scale_to_image(hxy, hw, [[0, 5], [0, 9], [0, 17], [5, 17]])
    hz = (hw[:, :, :1, 2] - hw[..., 2]) * metric[..., None]
    nz = xyz[:, 511:, 2].reshape(n, 2, 21)
    native_depth = (nz[:,:,:1]-nz)*depth_scale[:,None,None]
    depth_support = np.isfinite(hz)|np.isfinite(native_depth)
    local_z = np.where(np.isfinite(hz), hz, np.nan_to_num(native_depth))
    h = np.concatenate((hxy, local_z[..., None]), axis=-1)
    quality = np.full(usable.shape, .86)
    if 'scores' in data and 'score_valid' in data:
        idx = data['score_valid'][:, 511:].reshape(quality.shape)
        quality = np.where(idx, np.clip(data['scores'][:, 511:].reshape(quality.shape), .05, 1.), quality)
    # Residual of the independently predicted local XYZ projected around the wrist.
    reproj = (hw[..., :2] - hw[:, :, :1, :2]) * metric[..., None, None] * [1, -1]
    residual = norm(reproj - (hxy - hxy[:, :, :1]))
    span = norm(h[:, :, 5] - h[:, :, 17])
    ratio = residual / np.maximum(.002, span[..., None])
    quality *= np.where(np.isfinite(ratio), 1 / (1 + np.maximum(0, ratio - .14) ** 2 * 7), .75)
    quality *= usable

    # Correct a simultaneous bilateral assignment error only when both pose wrists
    # strongly identify the other track. Ambiguous overlap keeps the source side.
    d_own = norm(h[:, :, 0, :2] - wrists[..., :2])
    d_cross = norm(h[:, :, 0, :2] - wrists[:, ::-1, :2])
    swap = ((d_cross < .38 * d_own) & (d_own > .9 * span) & (d_cross < .55 * span)).all(axis=1)
    optics = np.full((n, 2, 5, 5), np.nan) if appearance is None else np.asarray(appearance, float).copy()
    for values in (h, quality, optics, depth_support):
        values[swap] = values[swap, ::-1]
    wrist_z = np.where(np.isfinite(wrists[..., 0]), wrists[..., 2], .04)
    registered = np.isfinite(wrists[...,0]) & (
        (np.isfinite(body[:,15:17,2]) & np.isfinite(origin[:,None])) |
        (np.isfinite(xyz[:,15:17,2]) & np.isfinite(xyz[:,[11,12],2]).any(-1)[:,None]))
    h[..., 2] += wrist_z[..., None]
    h[~np.isfinite(h[..., 0])] = np.nan

    # Use the same ear registration and facial depth convention as the scene.
    shoulder = norm(pose[:, 11] - pose[:, 12])
    ear = median(np.where(np.isfinite(xy[:, [7, 8], 0]), bz[:, [7, 8]], np.nan), 1)
    face_offset = np.nan_to_num(np.clip(np.nan_to_num(ear), -.22 * shoulder, .19 * shoulder))
    face_z = median(xyz[:, 33 + np.array([234, 454]), 2], 1)
    face_z = np.where(np.isfinite(face_z), face_z, np.nan_to_num(xyz[:, 34, 2]))
    indices = 33 + FACE_PATCHES.ravel()
    facial = face_offset[:, None] + np.clip((face_z[:, None] - xyz[:, indices, 2]) * depth_scale[:, None] * .8, -.19, .19)
    cheek_chin = np.dstack((xy[:, indices], facial)).reshape(n, 3, 3, 3)
    # Upper-chest proxy follows the shoulder and hip axes. Each patch is bounded.
    shoulder_center = (pose[:, 11] + pose[:, 12]) * .5
    waist = (pose[:, 23] + pose[:, 24]) * .5
    down = unit(waist - shoulder_center)
    across = unit(pose[:, 12] - pose[:, 11])
    front = unit(np.cross(across, down))
    front *= np.where(front[:, 2:3] < 0, -1, 1)
    c = shoulder_center + shoulder[:, None] * (.23 * down + .20 * front)
    half_w, half_h = .34 * shoulder[:, None] * across, .18 * shoulder[:, None] * down
    chest = np.stack((c-half_w-half_h, c+half_w-half_h, c-half_w+half_h, c+half_w+half_h), axis=1)
    patches = np.concatenate((cheek_chin, chest[:, [[0, 1, 2], [1, 3, 2]]]), axis=1)
    return dict(points=h, quality=quality, wrists=wrists, patches=patches, optics=optics, swap=swap,
                depth_support=depth_support, registered=registered,
                time=data['timestamp_us'], frame=data['frame_index'], valid=data['time_valid'],
                projection=np.column_stack((data['segment_id'], size, sar, roi)))


def palm_dimensions(h):
    along = unit(h[..., 9, :] - h[..., 0, :])
    delta = np.diff(h[..., KNUCKLES, :], axis=-2)
    transverse = delta - np.sum(delta * along[..., None, :], axis=-1, keepdims=True) * along[..., None, :]
    return norm(transverse).sum(-1), norm(h[..., 9, :] - h[..., 0, :])


def profile(points, quality, optics, valid):
    n = len(points)
    widths, lengths = palm_dimensions(points)
    support = (quality[..., KNUCKLES].min(-1) > .36) & valid[:, None] & (widths > .003)
    typical = median(np.where(support, widths, np.nan), axis=None)
    if not np.isfinite(typical):
        return None
    # Length and soft-tissue calibres have separate supports. Single frames do
    # not establish a personal asymmetry or a subject-specific skin thickness.
    sides = []
    for s in range(2):
        ok = support[:, s] & (widths[:, s] > .45 * typical) & (widths[:, s] < 2.0 * typical)
        palm_axis = unit(np.cross(points[:,s,5]-points[:,s,17],points[:,s,9]-points[:,s,0]))
        # Repeated copies of one frontal pose do not establish a distinct
        # side shape. Require support at different inclinations for asymmetry.
        directions = palm_axis[ok]
        diversity = norm(np.std(directions,axis=0)) if len(directions) else 0
        individual = np.count_nonzero(ok) >= 5 and diversity >= .12
        width = float(median(widths[ok, s])) if individual else float(typical)
        length = float(median(lengths[ok,s])) if ok.sum()>=5 else width*1.26
        bones = norm(np.diff(points[:, s, 1:].reshape(n, 5, 4, 3), axis=2))
        q = quality[:, s, 1:].reshape(n, 5, 4)
        supported = np.minimum(q[:, :, :-1], q[:, :, 1:]) > .41
        supported &= ok[:, None, None] & (bones > width*.10) & (bones < width*1.15)
        estimates = median(np.where(supported, bones, np.nan))
        bones = np.where((supported.sum(0) >= 5) & np.isfinite(estimates), estimates, DEFAULT_LENGTH * width)
        # Frontal breadth and edge-on depth select different views, with a
        # transverse projected digit axis to avoid interpreting length as width.
        dorsal = unit(np.cross(points[:, s, 5] - points[:, s, 17], points[:, s, 9] - points[:, s, 0]))
        chain = points[:, s, 1:].reshape(n, 5, 4, 3)
        axis = unit(chain[..., 2, :] - chain[..., 0, :])
        across = unit(np.cross(axis, dorsal[:, None]))
        thickness_axis = unit(np.cross(across, axis))
        see_width, see_depth = abs(across[..., 2]) < .31, abs(thickness_axis[..., 2]) < .31
        measured = optics[:, s, :, 0] / (JOINT_DIAM * width)
        pad = optics[:, s, :, 3] / (PAD_DIAM * width)
        observed = (optics[:, s, :, 4] >= .62) & ok[:, None] & (measured > .56) & (measured < 1.65)
        see_width &= (abs(thickness_axis[..., 2]) > .64) & observed
        see_depth &= (abs(across[..., 2]) > .64) & observed
        width_ratio = np.where(np.isfinite(pad) & (pad > .6) & (pad < 1.6), .70*measured+.30*pad, measured)
        width_gain = np.where(see_width.sum(0) >= 4, median(np.where(see_width, width_ratio, np.nan)), 1)
        depth_relative = measured / np.array([16.5/19.1,16.1/17.2,16.5/17.3,15.4/16.2,13.7/14.3])
        depth_gain = np.where(see_depth.sum(0) >= 4, median(np.where(see_depth, depth_relative, np.nan)), 1)
        sides.append(dict(width=width, palmLength=length, palmDepth=.40 * width, palmBreadthRatio=None,
                          palmFrontSamples=0, palmSideSamples=0,
                          digitWidth=np.clip(width_gain, .72, 1.32).tolist(),
                          digitDepth=np.clip(depth_gain, .72, 1.32).tolist(),
                          profileSource='segment' if individual else 'symmetric',
                          lengthSamples=int(ok.sum()), breadthSamples=see_width.sum(0).tolist(),
                          depthSamples=see_depth.sum(0).tolist(), lengths=bones.tolist()))
    if not all(p['profileSource']=='segment' for p in sides):
        strong = next((p for p in sides if p['profileSource']=='segment'), None)
        for name in ('width','palmLength','palmDepth','lengths','digitWidth','digitDepth'):
            weights = [max(1,p['lengthSamples']) for p in sides]
            sym = strong[name] if strong else np.average([p[name] for p in sides],weights=weights,axis=0).tolist()
            for p in sides:
                if p['profileSource']=='symmetric':
                    p[name] = sym
    return sides


def fill_gaps(points, quality, wrists, time, widths):
    """Only interpolate bounded, compatible gaps in a registered hand track."""
    n = len(points)
    recovered = np.zeros(quality.shape, bool)
    complete = np.isfinite(points[..., 0])
    normals = unit(np.cross(points[:, :, 5]-points[:, :, 17], points[:, :, 9]-points[:, :, 0]))
    for gap in (1, 2, 3):
        lag = gap + 1
        if lag >= n:
            break
        a, b = points[:-lag], points[lag:]
        elapsed = time[lag:] - time[:-lag]
        bounds = complete[:-lag] & complete[lag:]
        for shift in range(1, lag):
            bounds &= ~complete[shift:n-lag+shift]
        nr = np.sum(normals[:-lag]*normals[lag:], axis=-1)
        bounds &= ((norm(a[:,:,0]-b[:,:,0]) < widths*1.75) & (np.nan_to_num(nr, nan=-1) > .20))[...,None]
        bounds &= (elapsed <= 150_000)[:,None,None]
        # No identity inference if a recovered wrist would be nearer the other
        # pose wrist, or far from its own visible anchor at this clock.
        off_a = a - a[:,:,:1]
        off_b = b - b[:,:,:1]
        for shift in range(1, lag):
            idx = slice(shift, n-lag+shift)
            t = ((time[idx]-time[:-lag])/elapsed)[:,None,None,None]
            center = (1-t)*a[:,:,:1]+t*b[:,:,:1]
            anchor = wrists[idx, :, :2]
            own = norm(center[:,:,0,:2]-anchor)
            cross = norm(center[:,:,0,:2]-anchor[:,::-1])
            consistent = ~np.isfinite(own) | ((own < widths*.85) & (~np.isfinite(cross) | (cross+widths*.22 > own)))
            ok = bounds & consistent[...,None]
            # An observed wrist places recovered fingers on this frame's hand.
            center = np.where(complete[idx,:,:1,None], points[idx,:,:1], center)
            candidate = center + (1-t)*off_a+t*off_b
            points[idx][ok] = candidate[ok]
            recovered[idx][ok] = True
            quality[idx][ok] = .23
    return recovered


def continuous_quality(rest, quality, widths, time):
    if len(rest) < 3:
        return
    phase = ((time[1:-1]-time[:-2])/(time[2:]-time[:-2]))[:,None,None,None]
    relative = rest - rest[:,:,:1]
    residual = norm(relative[1:-1] - (relative[:-2]*(1-phase) + relative[2:]*phase))
    change = norm(relative[2:]-relative[:-2])
    # Reject a local excursion only if neighboring trajectories also agree.
    outlier = np.maximum(0., residual - .45*change - .12*widths[...,None])/widths[...,None]
    weight = 1/(1 + 12 * outlier**2)
    expected = rest[1:-1,:,:1] + relative[:-2]*(1-phase) + relative[2:]*phase
    influence = np.where(np.isfinite(expected[...,0]), .83 * (1 - np.nan_to_num(weight, nan=1)), 0.)
    correction = np.nan_to_num(expected-rest[1:-1])*influence[...,None]
    projected = norm(correction[...,:2])
    # Consecutive joints moving together can represent a rapid finger turn.
    # A larger temporal adjustment is warranted only for an isolated joint.
    neighbors = np.zeros(projected.shape)
    for root in ROOTS:
        for i in range(root,root+4):
            adjacent = [j for j in (i-1,i+1) if root<=j<root+4]
            neighbors[...,i] = np.max(projected[...,adjacent],axis=-1)
    isolated = (projected>neighbors*3.0) & (neighbors < .085*widths[...,None])
    limit = widths[...,None]*np.where(isolated,.33,.055)
    taper = np.minimum(1,limit/np.maximum(projected,1e-8))
    correction[...,:2] *= taper[...,None]
    correction[...,2] = np.clip(correction[...,2],-.23*widths[...,None],.23*widths[...,None])
    quality[1:-1] *= np.where(np.isfinite(weight), 1-taper*(1-weight), 1.)
    rest[1:-1] += correction


def fit_base(points, profiles):
    width = np.array([p['width'] for p in profiles])
    length = np.array([p['palmLength'] for p in profiles])
    w0, l0 = palm_dimensions(points)
    along = unit(points[:,:,9]-points[:,:,0])
    root = points[:,:,:1].copy()
    offset = points[:,:,ROOTS]-root
    axial = np.sum(offset*along[:,:,None], axis=-1, keepdims=True)*along[:,:,None]
    scale_w = np.where(w0 > 1e-7, width / np.maximum(w0, 1e-7), 1)
    scale_l = np.where(l0 > 1e-7, length / np.maximum(l0, 1e-7), 1)
    target = root + axial*scale_l[...,None,None] + (offset-axial)*scale_w[...,None,None]
    # Fitting the global palm dimensions in XYZ can move its silhouette by
    # dozens of pixels when the monocular depth estimate is foreshortened.
    # Preserve the measured projection and absorb most of that discrepancy in Z.
    target[...,:2] = .88*points[:,:,ROOTS,:2]+.12*target[...,:2]
    points[:,:,ROOTS] = np.where(np.isfinite(target), target, points[:,:,ROOTS])


def finger_prior(chain, quality, points):
    """Weak, digit-specific closing plane, with distal coupling on weak evidence."""
    across = unit(points[:,:,5] - points[:,:,17])
    along = unit(points[:,:,9] - points[:,:,0])
    dorsal = unit(np.cross(across, along)) * np.array([1,-1])[None,:,None]
    seg = unit(np.diff(chain, axis=-2))
    # Opposition brings the first metacarpal into the palm while flexing it.
    # Reliable isolated CMC observations dominate the coupled anatomical prior.
    opp = thumb_opposition(points,dorsal)
    thumb_dir = unit((1-.88*opp[...,None])*across + (.35+.40*opp[...,None])*along -
                     (.19+.65*opp[...,None])*dorsal)
    thumb_strength = .32*(1-quality[:,:,0,1])**2
    thumb_length = norm(chain[:,:,0,1]-chain[:,:,0,0])
    chain[:,:,0,1] += np.nan_to_num(thumb_dir-seg[:,:,0,0])*(thumb_strength*thumb_length)[...,None]
    # A radial fan converges toward the thenar side during closing. Keep the
    # observed proximal bend and weaken the lateral prior in extension.
    axial = np.array([.12, .025, -.055, -.14])[None,None,:,None]
    fwd = unit(along[:,:,None] + axial*across[:,:,None])
    first = seg[:,:,1:,0]
    flex = np.clip(-np.sum(first*dorsal[:,:,None],axis=-1),0,1)
    neutral = unit(fwd*np.sum(first*fwd,axis=-1,keepdims=True) +
                   dorsal[:,:,None]*np.sum(first*dorsal[:,:,None],axis=-1,keepdims=True))
    weight = (.36 * flex * (1-quality[:,:,1:,1])**2)[...,None]
    chain[:,:,1:,1] += np.nan_to_num(neutral-first)*norm(chain[:,:,1:,1]-chain[:,:,1:,0])[...,None]*weight
    # Rotate the middle shaft about its measured PIP hinge axis. Favor a
    # coupled DIP only with low confidence, so independently extended tips survive.
    u, v = seg[...,0,:], seg[...,1,:]
    bend = np.arccos(np.clip(np.sum(u*v,axis=-1), -1., 1.))
    hinge = unit(np.cross(u,v))
    angle = (.64*bend)[...,None]
    target = v*np.cos(angle)+np.cross(hinge,v)*np.sin(angle)
    weight = np.clip((.59-quality[...,3])/.59, 0, 1)[...,None] * .65
    chain[...,3,:] += np.nan_to_num(target-seg[...,2,:])*norm(chain[...,3,:]-chain[...,2,:])[...,None]*weight
    # The tracked dorsal crests and the center of a flexing hinge need not
    # coincide. Offset only the two internal pivots toward the bend bisector,
    # using the adjacent measured lengths as the local anatomical scale.
    joint_radius = np.array([.078,.072,.076,.070,.063])[None,None,:,None]
    for k in (1,2):
        hinge_inset = seg[...,k,:]-seg[...,k-1,:]
        valid_length = norm(chain[...,k,:]-chain[...,k-1,:])[...,None]
        chain[...,k,:] += np.nan_to_num(hinge_inset*valid_length)*joint_radius*(1 if k==1 else .78)
    return dorsal


def solve_digits(chain, lengths, quality):
    """Alternating weighted joint fits, followed by an exact root-to-tip pass."""
    target = chain.copy()
    observed = np.isfinite(target[...,0])
    weight = np.array([0., .35, .29, .84])*quality
    segments = np.isfinite(chain[...,:-1,0]) & np.isfinite(chain[...,1:,0])
    for iteration in range(9):
        for i in (2,1,0):
            diff = chain[...,i,:] - chain[...,i+1,:]
            p = chain[...,i+1,:] + unit(diff)*lengths[...,i,None]
            if i:
                chain[...,i,:] = np.where(segments[...,i,None], p, chain[...,i,:])
                chain[...,i,:] += (target[...,i,:]-chain[...,i,:])*weight[...,i,None]
        chain[...,0,:] = target[...,0,:]
        for i in range(3):
            ray = chain[...,i+1,:]-chain[...,i,:]
            # Collinear 180-degree folds use their original, observed direction.
            ray = np.where((norm(ray)<1e-9)[...,None],target[...,i+1,:]-target[...,i,:],ray)
            p = chain[...,i,:]+unit(ray)*lengths[...,i,None]
            chain[...,i+1,:] = np.where(segments[...,i,None], p, chain[...,i+1,:])
        if iteration < 8:
            chain += np.where(observed[...,None], (target-chain)*weight[...,None], 0)
    return chain


def fit_projection(chain, target, lengths, quality):
    """Fit the projected targets subject to feasible bone reach, then lift to 3-D."""
    ray = np.diff(chain,axis=-2)
    observed_ray = np.diff(target,axis=-2)
    old_z = np.where(np.abs(observed_ray[...,2])>1e-5,observed_ray[...,2],ray[...,2])
    # A low-confidence detection retains most of the articulated estimate.
    alpha = np.clip(.28+.76*quality,0,.96)[...,None]
    reference = chain[...,:2]*(1-alpha)+target[...,:2]*alpha
    xy = reference.copy()
    # Each projected bone must fit within its calibrated 3-D sphere. Under
    # this inequality an already feasible tip and stable neighbors stay put.
    for _ in range(7):
        for i in (2,1):
            d = xy[...,i,:]-xy[...,i+1,:]
            exceed = np.maximum(norm(d)-lengths[...,i],0.)
            xy[...,i,:] -= np.nan_to_num(unit(d)*exceed[...,None])*(.91-.49*quality[...,i,None])
        xy[...,0,:] = chain[...,0,:2]
        for i in range(3):
            d = xy[...,i+1,:]-xy[...,i,:]
            exceed = np.maximum(norm(d)-lengths[...,i],0.)
            xy[...,i+1,:] -= np.nan_to_num(unit(d)*exceed[...,None])
    chain[...,:2] = xy
    for i in range(3):
        dxy = xy[...,i+1,:]-xy[...,i,:]
        z = np.sqrt(np.maximum(0.,lengths[...,i]**2 - np.sum(dxy*dxy,axis=-1)))
        sign = np.where(old_z[...,i]<0.,-1.,1.)
        chain[...,i+1,2] = np.where(np.isfinite(dxy[...,0]),chain[...,i,2]+sign*z,chain[...,i+1,2])


def limit_joint_rotation(chain, reference, lengths, quality):
    """Reconstruct from calibrated lengths, bounding departures from observed axes.

    Reprojection alone has two depth solutions at every joint and an extended
    finger can become a hook. Apply one shared axis correction per digit, then
    only a small extra angular adjustment at each of its observed hinges.
    """
    candidate = unit(np.diff(chain,axis=-2))
    original = unit(np.diff(reference,axis=-2))
    axis_changes = np.cross(original,candidate)
    common = np.nan_to_num(median(axis_changes,axis=-2))
    magnitude = norm(common)
    # Small-angle Rodrigues rotation, common to all three shafts. Maintains
    # measured interphalangeal angles even as the projection is brought closer.
    axis = unit(common)[...,None,:]
    theta = np.minimum(np.arcsin(np.minimum(magnitude,1.)),np.deg2rad(12.))[...,None,None]
    aligned = original*np.cos(theta)+np.cross(axis,original)*np.sin(theta)
    aligned += axis*np.sum(axis*original,axis=-1,keepdims=True)*(1-np.cos(theta))
    angular_distance = np.arccos(np.clip(np.sum(aligned*candidate,axis=-1),-1,1))
    support = np.minimum(quality[...,:-1],quality[...,1:])
    cone = np.deg2rad(3.0+6.*(1.-support))
    direction = unit(candidate-aligned*np.sum(candidate*aligned,axis=-1,keepdims=True))
    angle = np.minimum(cone,angular_distance)[...,None]
    final = unit(aligned*np.cos(angle)+direction*np.sin(angle))
    for i in range(3):
        target = chain[...,i,:]+final[...,i,:]*lengths[...,i,None]
        chain[...,i+1,:] = np.where(np.isfinite(target),target,chain[...,i+1,:])


def thumb_opposition(points, dorsal):
    across = unit(points[:,:,5]-points[:,:,17])
    along = unit(points[:,:,9]-points[:,:,0])
    mc = unit(points[:,:,2]-points[:,:,1])
    distal = unit(points[:,:,4]-points[:,:,2])
    # Opposition combines CMC adduction across the palm, palmar flexion and
    # the pad turning toward the other fingertips. No position-only axial claim.
    inward = np.clip((.40 - np.sum(mc*across,axis=-1))/.95,0,1)
    palm = np.clip((.15 - np.sum(mc*dorsal,axis=-1))/.9,0,1)
    curl = np.clip((.45 - np.sum(distal*along,axis=-1)),0,1)
    return np.nan_to_num(.52*inward + .33*palm + .15*curl)


def closest_on_segment(p, a, b):
    ab = b-a
    t = np.clip(np.sum((p-a)*ab, axis=-1)/np.maximum(np.sum(ab*ab,axis=-1), 1e-12), 0., 1.)
    return a+t[...,None]*ab, t


def capsule_pair(a, b, c, d):
    """Closest pair of axis points for two finite capsule center lines."""
    u, v, w = b-a, d-c, a-c
    aa, bb, cc = np.sum(u*u,axis=-1), np.sum(u*v,axis=-1), np.sum(v*v,axis=-1)
    dd, ee = np.sum(u*w,axis=-1), np.sum(v*w,axis=-1)
    denom = aa*cc-bb*bb
    s = np.clip(np.where(denom>1e-15,(bb*ee-cc*dd)/np.maximum(denom,1e-15),0.),0,1)
    p = a+s[...,None]*u
    q, _ = closest_on_segment(p,c,d)
    p, _ = closest_on_segment(q,a,b)
    q, _ = closest_on_segment(p,c,d)
    return p,q


def touch_phases(gap, supported, width, active=False):
    """Schmitt band in surface space. A deep one-frame touch lasts one frame."""
    phases = np.zeros(len(gap), dtype=np.uint8)
    for i in range(len(gap)):
        observed = supported[i] and np.isfinite(gap[i])
        touching = observed and gap[i] <= width*(.016 if active else .001)
        if touching:
            phases[i] = 2 if active else 1
        elif active:
            phases[i] = 3
        active = touching
    return phases


def contact_surfaces(points, inferred, profiles, patches, registered=None, previous_contacts=None):
    n = len(points)
    if registered is None:
        registered = np.ones((n,2),bool)
    widths = np.array([p['width'] for p in profiles])
    pressure = np.zeros((n,2,5))
    events = [[[], []] for _ in range(n)]
    chains = points[:,:,1:].reshape(n,2,5,4,3)
    radii = widths[:,None]*PAD_DIAM[None,:]*np.array([p['digitWidth'] for p in profiles])*.48
    pads = .35*chains[...,2,:]+.65*chains[...,3,:]
    weak = inferred[:,:,1:].reshape(n,2,5,4).any(-1)
    distal = unit(chains[...,3,:]-chains[...,2,:])
    along = unit(points[:,:,9]-points[:,:,0])
    across = unit(points[:,:,5]-points[:,:,17])
    palmar = -unit(np.cross(across,along))*np.array([1,-1])[None,:,None]
    pad_axis = np.broadcast_to(palmar[:,:,None],distal.shape).copy()
    # The pulp of an opposed thumb faces the other digits on the ulnar
    # side, while the nail stays dorsal to its distal shaft.
    pad_axis[:,:,0] = unit(.55*palmar-.83*across)
    pad_axis = unit(pad_axis-distal*np.sum(pad_axis*distal,axis=-1,keepdims=True))

    def record(side, digit, other, target, kinds, gap, ok, width):
        held = previous_contacts and any(
            c['digit']==digit and c['otherDigit']==other and c['target']==target and c['phase']!='release'
            for c in previous_contacts[side])
        phases = touch_phases(gap, ok, width, bool(held))
        compression = np.where((phases==1)|(phases==2),
                               np.clip(.12 - np.nan_to_num(gap, nan=width) / (.15*width),.08,1),0)
        pressure[:,side,digit] = np.maximum(pressure[:,side,digit],compression)
        for i in np.flatnonzero(phases):
            kind = kinds if isinstance(kinds,str) else kinds[i]
            events[i][side].append(dict(digit=digit, target=target, otherDigit=other, kind=str(kind),
                                        phase=('none','onset','hold','release')[phases[i]],
                                        gap=float(round(gap[i],6)) if np.isfinite(gap[i]) else None))
        return compression

    # A tip has a rounded terminus, a pulp inset from it and a lateral edge.
    # Compare each candidate on its surface, retaining the nearest label.
    for s, width in enumerate(widths):
        for other in range(1,5):
            thumb, finger = chains[:,s,0], chains[:,s,other]
            p, q = pads[:,s,0], pads[:,s,other]
            shaft, t = closest_on_segment(p, finger[:,1],finger[:,2])
            tip_shaft, tip_t = closest_on_segment(thumb[:,3],finger[:,2],finger[:,3])
            r, f = radii[s,0], radii[s,other]
            # Each end tapers into the landmark. The opposing pads use the
            # fleshy subterminal cross-section and its smaller axial radius.
            candidates = np.stack((norm(thumb[:,3]-finger[:,3])-.23*(r+f),
                norm(p-q)-.82*(r+f), norm(p-shaft)-(r+.92*f),
                norm(thumb[:,3]-tip_shaft)-f*(.09+.65*np.clip((1.-tip_t)/.32,0.,1.))),axis=1)
            tip_ray = unit(finger[:,3]-thumb[:,3])
            ends_face = ((distal[:,s,0]*tip_ray).sum(-1)>.12)&((distal[:,s,other]*-tip_ray).sum(-1)>.12)
            pad_ray = unit(q-p)
            facing = ((pad_axis[:,s,0]*pad_ray).sum(-1)>-.18)&((pad_axis[:,s,other]*-pad_ray).sum(-1)>-.18)
            candidates[~ends_face,0] = np.nan
            candidates[~facing,1] = np.nan
            candidates[(t<.06)|(t>.96),2] = np.nan
            j = np.argmin(np.where(np.isfinite(candidates),candidates,np.inf),axis=1)
            gap = np.take_along_axis(candidates,j[:,None],axis=1)[:,0]
            ok = ~weak[:,s,0] & ~weak[:,s,other]
            kinds = np.array(['tip-tip','pad-pad','lateral','lateral'])[j]
            load = record(s,0,other,'self',kinds,gap,ok,width)
            pressure[:,s,other] = np.maximum(pressure[:,s,other],load)
            # A constrained distal solve after contact moves only the pads
            # that actually collide. It never closes an open gap.
            centers = np.stack((finger[:,3],q,shaft,tip_shaft),axis=1)
            origin = np.where(np.isin(j,[0,3])[:,None],thumb[:,3],p)
            normal = unit(origin-centers[np.arange(n),j])
            push = np.clip(-np.nan_to_num(gap,nan=0)-.008*width,0,.07*width) * ok
            displacement = np.nan_to_num(normal)*push[:,None]
            thumb[:,3] += .55*displacement
            finger[:,3] -= .45*displacement

    # Per-frame capsule broad phase: only interact in an overlapping hand box.
    near = registered.all(-1) & (norm(points[:,0,9]-points[:,1,9]) < 3.4 * max(widths))
    near &= ~inferred[:,0,[0,5,9,17]].any(-1) & ~inferred[:,1,[0,5,9,17]].any(-1)
    prior_overlap = previous_contacts and any(c['target']=='right-hand' and c['phase']!='release'
                                              for c in previous_contacts[0])
    if near.any() or prior_overlap:
        # Fifteen phalanges and five capsule strips across the palm per hand.
        starts = np.concatenate((chains[:,:,:,:3].reshape(n,2,15,3),
                                 points[:,:,[0,0,0,5,9]]),axis=2)
        ends = np.concatenate((chains[:,:,:,1:].reshape(n,2,15,3),
                               points[:,:,[5,9,17,13,17]]),axis=2)
        bone_r = np.concatenate((np.repeat(radii,3,axis=1)*np.tile([1.10,1.,.77],5),
                                 widths[:,None]*np.array([.17,.19,.16,.14,.14])),axis=1)
        invalid = np.concatenate((np.repeat(weak,3,axis=2),
                         inferred[:,:,[0,0,0,5,9]] | inferred[:,:,[5,9,17,13,17]]),axis=2)
        order_z = points[:,0,0,2] - points[:,1,0,2]
        depth_push = np.zeros(n)
        for l in range(starts.shape[2]):
            p,q = capsule_pair(starts[:,0,l:l+1],ends[:,0,l:l+1],starts[:,1],ends[:,1])
            delta = p-q
            radius = bone_r[0,l]+bone_r[1]
            distance = norm(delta)
            distance[invalid[:,1] | invalid[:,0,l,None] | ~near[:,None]] = np.nan
            j = np.argmin(np.where(np.isfinite(distance),distance-radius,np.inf),axis=1)
            gap = (distance-radius)[np.arange(n),j]
            d = delta[np.arange(n),j]
            separated = np.abs(d[:,2]) > .035*np.mean(widths)
            compatible = (d[:,2]*order_z>=0) | (np.abs(order_z)<.2*min(widths))
            # Keep the source XY including visible negative space. At a well-
            # ordered crossing, move the skins apart along the existing depth order.
            desired_z = np.sqrt(np.maximum(0,radius[j]**2 - np.sum(d[:,:2]**2,axis=-1)))
            push = np.sign(d[:,2])*np.clip(desired_z-np.abs(d[:,2]),0,.23*min(widths))
            push = np.where(near & separated & compatible & np.isfinite(gap) & (gap<0),push,0.)
            depth_push = np.where(np.abs(push)>np.abs(depth_push),push,depth_push)
            if l<15 and l%3==2:
                for other in range(5):
                    ok = near & separated & (j//3==other)
                    record(0,l//3,other,'right-hand','surface',gap,ok,min(widths))
                    record(1,other,l//3,'left-hand','surface',gap,ok,min(widths))
        points[:,0,:,2] += .5*depth_push[:,None]
        points[:,1,:,2] -= .5*depth_push[:,None]
    # A fingertip may support itself on one of the bounded scene triangles.
    # The normal is oriented toward the camera for the visible skin surface.
    a,b,c = patches[:,:,0],patches[:,:,1],patches[:,:,2]
    u,v = b-a,c-a
    normal = unit(np.cross(u,v))
    normal *= np.where(normal[...,2:3]<0,-1.,1.)
    uu,vv,uv = np.sum(u*u,-1),np.sum(v*v,-1),np.sum(u*v,-1)
    det = uu*vv-uv**2
    for s,width in enumerate(widths):
        for digit in range(5):
            pad = .35*chains[:,s,digit,2]+.65*chains[:,s,digit,3]
            delta = pad[:,None]-a
            signed = np.sum(delta*normal,-1)
            ud,vd = np.sum(u*delta,-1),np.sum(v*delta,-1)
            beta = (vv*ud-uv*vd)/np.maximum(det,1e-12)
            gamma = (uu*vd-uv*ud)/np.maximum(det,1e-12)
            within = (det>1e-12)&(beta>=0)&(gamma>=0)&(beta+gamma<=1)
            gap = signed-radii[s,digit]*.83
            # Deep projection ambiguity does not impute contact through a face.
            within &= signed > -.045*width
            nearest = np.argmin(np.where(within,abs(gap),np.inf),axis=1)
            for k,target in enumerate(SURFACES):
                # Combine both triangles of the same chest into one event track.
                if k==4:
                    continue
                chosen = ((nearest==k)|(nearest==4)) if k==3 else (nearest==k)
                chosen &= within[np.arange(n),nearest] & ~weak[:,s,digit] & registered[:,s]
                depth = gap[np.arange(n),nearest]
                load = record(s,digit,None,target,'support',depth,chosen,width)
                push = np.where(load>0,np.clip(-depth-.008*width,0,.11*width),0)
                chains[:,s,digit,3] += np.nan_to_num(normal[np.arange(n),nearest])*push[:,None]
    return pressure,events


@dataclass
class Segment:
    points: np.ndarray
    profiles: list
    inferred: np.ndarray
    opposition: np.ndarray
    roll: np.ndarray
    pressure: np.ndarray
    contacts: list
    swapped: np.ndarray

    def frame(self, i):
        result = []
        for s,p in enumerate(self.profiles):
            points = self.points[i,s]
            if not np.isfinite(points[:,0]).any():
                result.append(None)
                continue
            result.append({**{k:v for k,v in p.items() if k!='lengths'},
                          'points':[row.round(8).tolist() if np.isfinite(row).all() else None for row in points],
                          'inferred':self.inferred[i,s].tolist(), 'opposition':float(self.opposition[i,s]),
                          'roll':self.roll[i,s].round(5).tolist(), 'pressure':self.pressure[i,s].round(4).tolist(),
                          'contacts':self.contacts[i][s], 'reassigned':bool(self.swapped[i])})
        return result


def apply_references(profiles, data, references):
    if not references:
        return
    frames = {int(f):i for i,f in enumerate(data['frame'])}
    for record in references.get('segments',[]):
        if record.get('segment_id')!=data['projection'][0,0]:
            continue
        for s,side in enumerate(('left','right')):
            refs = record.get('hands',{}).get(side,{})
            p = data['points'][:,s]
            cosine = abs(unit(np.cross(p[:,5]-p[:,17],p[:,9]-p[:,0]))[:,2])
            for view in ('front','side'):
                ratios = {}
                for sample in refs.get(view,[]):
                    frame = sample.get('frame_index')
                    i = frames.get(frame)
                    if i is None or not data['valid'][i]:
                        continue
                    if view=='front':
                        top,bottom = sample.get('exterior_px'),sample.get('centers_px')
                        supported = cosine[i]>.75
                    else:
                        top,bottom = sample.get('thickness_px'),sample.get('center_scale_px')
                        supported = cosine[i]<.45
                    if not supported or not all(isinstance(x,(int,float)) and np.isfinite(x) and x>=3 for x in (top,bottom)):
                        continue
                    ratio = top/bottom
                    if (.99<=ratio<=1.80 if view=='front' else .19<=ratio<=.85):
                        ratios[frame] = ratio
                if len(ratios)<3:
                    continue
                ratio = float(np.median(list(ratios.values())))
                if view=='front':
                    profiles[s].update(palmBreadthRatio=ratio,palmFrontSamples=len(ratios))
                else:
                    profiles[s].update(palmDepth=ratio*profiles[s]['width'],palmSideSamples=len(ratios))


def fit_segment(data, profiles=None, live=False, references=None, previous_contacts=None):
    points,quality = data['points'].copy(),data['quality'].copy()
    if profiles is None:
        profiles = profile(points,quality,data['optics'],data['valid'])
    if profiles is None:
        return None
    apply_references(profiles,data,references)
    widths = np.array([p['width'] for p in profiles])
    continuous_quality(points,quality,widths,data['time'])
    inferred = fill_gaps(points,quality,data['wrists'],data['time'],widths)
    if live and len(points)>1:
        for s,width in enumerate(widths):
            # One-sided support is restricted to a tracked ipsilateral wrist.
            # Only retain a very recent orientation when the other wrist is clear.
            anchor = data['wrists'][-1,s]
            other = data['wrists'][-1,1-s]
            if not np.isfinite(anchor).all() or norm(anchor-other)<width*.75:
                continue
            current = points[-1,s]
            for k in range(len(points)-2,max(-1,len(points)-5),-1):
                previous = points[k,s]
                if data['time'][-1]-data['time'][k]>100_000 or not np.isfinite(previous[0]).all():
                    continue
                anchor_shift = anchor-data['wrists'][k,s]
                if not np.isfinite(anchor_shift).all() or norm(anchor_shift)>width*.70:
                    continue
                shifted = previous + anchor_shift
                if np.isfinite(current[0]).all():
                    shifted = previous + current[0]-previous[0]
                missing = ~np.isfinite(current[:,0]) & np.isfinite(shifted[:,0]) & ~inferred[k,s]
                current[missing] = shifted[missing]
                quality[-1,s,missing] = .19
                inferred[-1,s,missing] = True
    reference = points[:,:,1:].reshape(len(points),2,5,4,3).copy()
    fit_base(points,profiles)
    chains = points[:,:,1:].reshape(len(points),2,5,4,3)
    confidence = quality[:,:,1:].reshape(len(points),2,5,4)
    dorsal = finger_prior(chains,confidence,points)
    lengths = np.array([p['lengths'] for p in profiles])
    targets = chains.copy()
    solve_digits(chains,lengths,confidence)
    fit_projection(chains,targets,lengths,confidence)
    limit_joint_rotation(chains,reference,lengths,confidence)
    opposition = thumb_opposition(points,dorsal)
    # Geometric axial estimate. The renderer independently incorporates the
    # optical plate direction in its local frame when that side is visible.
    first, last = unit(chains[...,1,:]-chains[...,0,:]), unit(chains[...,3,:]-chains[...,2,:])
    hinge = np.cross(first,last)
    across = unit(np.cross(first,dorsal[:,:,None]))
    lateral = np.sum(hinge*dorsal[:,:,None],axis=-1)
    bending = np.abs(np.sum(hinge*across,axis=-1))
    roll = np.nan_to_num(np.arctan2(lateral,1+bending)) * np.array([.18,.32,.27,.34,.40])
    roll[:,:,0] += opposition * np.array([.58,-.58])
    unsupported = inferred | ~data.get('depth_support',np.isfinite(points[...,2]))
    pressure,events = contact_surfaces(points,unsupported,profiles,data['patches'],data.get('registered'),previous_contacts)
    # A second exact solve is needed only for chain tips displaced by a contact.
    lengths_now = norm(np.diff(chains,axis=-2))
    contact_shift = np.isfinite(lengths_now) & (abs(lengths_now-lengths)>1e-8)
    if contact_shift.any():
        adjusted = solve_digits(chains.copy(),lengths,confidence)
        limit_joint_rotation(adjusted,reference,lengths,confidence)
        np.copyto(chains,adjusted,where=contact_shift.any(-1)[...,None,None])
    return Segment(points,profiles,inferred,opposition,np.clip(roll,-.82,.82),pressure,events,data['swap'])


@dataclass
class Motion:
    starts: np.ndarray
    segments: list

    def frame(self, i):
        s = int(np.searchsorted(self.starts,i,side='right'))-1
        seg = self.segments[s]
        return seg.frame(i-self.starts[s]) if seg is not None else [None,None]


def fit_take(data, references):
    n = len(data['frame'])
    if n<=512:
        return fit_segment(data,references=references)
    # Uniformly sample the entire take for profile estimation; all annotated
    # reference frames are still checked against the full track.
    step = max(1,(n+4095)//4096)
    profiles = profile(*(data[k][::step] for k in ('points','quality','optics','valid')))
    if profiles is None:
        return None
    apply_references(profiles,data,references)
    result = None
    for start in range(0,n,512):
        end = min(n,start+512)
        lo,hi = max(0,start-6),min(n,end+6)
        previous = result.contacts[lo-1] if lo else None
        local = fit_segment({k:v[lo:hi] for k,v in data.items()},profiles,previous_contacts=previous)
        if result is None:
            def storage(array):
                return np.empty((n,*array.shape[1:]),array.dtype)
            result = Segment(storage(local.points),profiles,storage(local.inferred),storage(local.opposition),
                             storage(local.roll),storage(local.pressure),[],storage(local.swapped))
        for name in ('points','inferred','opposition','roll','pressure','swapped'):
            getattr(result,name)[start:end] = getattr(local,name)[start-lo:end-lo]
        result.contacts.extend(local.contacts[start-lo:end-lo])
    return result


def build_motion(chunks, references=None, frame_count=None):
    if frame_count is None:
        pieces = [project_chunk(arrays, appearance) for arrays,appearance in chunks]
        data = {k:np.concatenate([p[k] for p in pieces]) for k in pieces[0]}
        del pieces
    else:
        # A sequential read of verified point chunks. Keep only the compact
        # hand/anchor projections, never 553 points times the package length.
        data = {}
        start = 0
        for arrays,appearance in chunks:
            part = project_chunk(arrays,appearance)
            end = start+len(part['frame'])
            for k,v in part.items():
                if k not in data:
                    data[k] = np.empty((frame_count,*v.shape[1:]),v.dtype)
                data[k][start:end] = v
            start = end
        if start!=frame_count:
            raise ValueError("La cantidad de cuadros difiere del manifiesto de puntos.")
    # A shot change, a missing source step, a different ROI or an invalid clock
    # cuts the inference support. Subsampled takes may retain a regular stride.
    step = np.diff(data['frame'])
    regular = int(np.median(step)) if len(step) else 1
    breaks = ((step!=max(1,regular)) | (np.diff(data['time'])>250_000) |
              (np.diff(data['time'])<=0) | ~data['valid'][1:] | ~data['valid'][:-1] |
              np.any(data['projection'][1:]!=data['projection'][:-1],axis=1))
    starts = np.r_[0,np.flatnonzero(breaks)+1]
    segments = [fit_take({k:v[a:b] for k,v in data.items()},references)
                for a,b in zip(starts,np.r_[starts[1:],len(data['time'])])]
    return Motion(starts,segments)


class LiveMotion:
    """Bounded causal preview history; a new detector worker starts a new take."""

    def __init__(self):
        self.history = deque(maxlen=32)
        self.fixed = [None, None]

    def append(self, row):
        data = project_chunk({k:np.asarray(v)[None] for k,v in row.items()},
                             None if 'hand_surface' not in row else row['hand_surface'][None])
        if self.history:
            prev = self.history[-1]
            dt = int(data['time'][0])-int(prev['time'][0])
            if not (0<dt<=250_000 and data['valid'][0] and prev['valid'][0]
                    and data['frame'][0]>prev['frame'][0] and np.array_equal(prev['projection'],data['projection'])):
                self.history.clear()
                self.fixed = [None, None]
        self.history.append(data)

    def latest(self):
        if not self.history:
            return [None,None]
        data = {k:np.concatenate([p[k] for p in self.history]) for k in self.history[-1]}
        profiles = profile(data['points'],data['quality'],data['optics'],data['valid'])
        if profiles is None:
            return [None,None]
        for s,p in enumerate(profiles):
            if self.fixed[s] is None and p['lengthSamples']>=16:
                self.fixed[s] = p
            if self.fixed[s] is not None:
                profiles[s] = self.fixed[s]
        seg = fit_segment(data,profiles,live=True)
        return seg.frame(-1)
