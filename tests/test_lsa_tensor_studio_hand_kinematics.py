"""Display-layer checks with known geometry, labels, clocks and surface contacts."""
import numpy as np
import pytest

from visualization_tools.lsa_tensor_studio import hand_motion as hm


def scene(count=24):
    t = np.arange(count)
    left = np.zeros((21,3))
    for d, x in enumerate([.047,.04,.015,-.013,-.039]):
        root = 1+d*4
        left[root] = [x,.055 if d==0 else .114-.006*abs(d-2),0]
        for j in range(1,4):
            left[root+j] = left[root+j-1]+np.array([.022 if d==0 else .002, .032-.004*j, .002*j])
    points = np.zeros((count,2,21,3))
    for i in range(count):
        a = .56*np.sin(i*.24)
        matrix = [[np.cos(a),0,np.sin(a)],[0,1,0],[-np.sin(a),0,np.cos(a)]]
        points[i,0] = left @ matrix + [-.20,0,.10]
        points[i,1] = left * [-1.16,1.10,1.12] @ matrix + [.21,.02,.11]
    return dict(points=points,quality=np.full((count,2,21),.93),wrists=points[:,:,0].copy(),
                patches=np.full((count,5,3,3),np.nan),optics=np.zeros((count,2,5,5)),
                frame=t,time=t*33_333,valid=np.ones(count,bool),swap=np.zeros(count,bool),
                projection=np.zeros((count,8)))


def raw_chunk(data):
    n=len(data['points'])
    native=np.zeros((n,553,3),dtype='f')
    usable=np.zeros((n,553),bool)
    h=data['points']
    native[:,511:,:]=np.stack((h[...,0]+.5,.5-h[...,1],-(h[...,2]-h[:,:,:1,2])),axis=-1).reshape(n,42,3)
    usable[:,511:]=np.isfinite(native[:,511:,0])
    native[:,15:17,:]=np.stack((h[:,:,0,0]+.5,.5-h[:,:,0,1],-h[:,:,0,2]),axis=-1)
    usable[:,15:17]=True
    xyz=np.where(np.isfinite(native),native,0)
    return dict(native_xyz=xyz,native_valid=np.broadcast_to(usable[...,None],xyz.shape),
                point_usable=usable,timestamp_us=data['time'],frame_index=data['frame'],
                time_valid=data['valid'],segment_id=np.zeros(n,int),image_size=np.tile([1000,1000],(n,1)),
                roi_xyxy=np.tile([0,0,1000,1000],(n,1)))


def angles(chain):
    directions=hm.unit(np.diff(chain,axis=-2))
    return np.rad2deg(np.arccos(np.clip((directions[...,:-1,:]*directions[...,1:,:]).sum(-1),-1,1)))


def test_joint_perturbation_stabilizes_bones_preserves_tip_and_source():
    data=scene()
    original=data['points'].copy()
    data['points'][12,0,6] += [.031,-.019,.024]
    source=data['points'].copy()
    fitted=hm.fit_segment(data)
    assert np.array_equal(data['points'],source)
    chain=fitted.points[:,:,1:].reshape(24,2,5,4,3)
    lengths=hm.norm(np.diff(chain,axis=-2))
    assert np.max(np.ptp(lengths,axis=0)) < 1e-9
    assert np.linalg.norm(fitted.points[12,0,6]-original[12,0,6]) < .6*np.linalg.norm(source[12,0,6]-original[12,0,6])
    assert np.linalg.norm(fitted.points[12,0,8,:2]-original[12,0,8,:2]) < .009
    assert fitted.profiles[1]['width']>fitted.profiles[0]['width']
    assert fitted.frame(12)==fitted.frame(12)


def test_gap_recovers_only_bracketed_compatible_side_and_keeps_contacts_unknown():
    data=scene()
    # Full hand loss with independent, unchanged body-side wrist support.
    data['points'][8,0]=np.nan
    data['quality'][8,0]=0
    data['points'][13:18,1]=np.nan
    data['quality'][13:18,1]=0
    s=hm.fit_segment(data)
    assert s.inferred[8,0].all()
    assert s.frame(8)[0]['contacts']==[]
    assert s.frame(15)[1] is None
    assert not s.inferred[:,1].any()
    # Large in-plane rotation across the hole rejects a false reappearance.
    data['points'][9,0,:,0]=2*data['points'][9,0,0,0]-data['points'][9,0,:,0]
    s=hm.fit_segment(data)
    assert not s.inferred[8,0].any()


def test_segment_cuts_preclude_rescue_across_an_roi_or_clock_change():
    d=scene()
    c=raw_chunk(d)
    c['point_usable'][11,511:532]=False
    c['native_valid']=np.broadcast_to(c['point_usable'][...,None],c['native_xyz'].shape)
    c['roi_xyxy'][12:,0]=10
    m=hm.build_motion([(c,None)])
    assert list(m.starts)==[0,12]
    assert m.frame(11)[0] is None
    c['roi_xyxy'][:]=[0,0,1000,1000]
    c['timestamp_us'][12:]+=250_000
    assert list(hm.build_motion([(c,None)]).starts)==[0,12]


def test_rotation_bound_avoids_false_hooks_with_same_projected_tip():
    data=scene()
    # A plausible projection of a straight joint has opposite depth lifts.
    # A varying within-frame length previously folded an open tip toward its DIP.
    src=data['points']
    for j in (1,5,9,13,17):
        src[12,1,j+1:j+4,2]=src[12,1,j,2]+np.array([.018,.034,.048])
    fitted=hm.fit_segment(data)
    original=src[12,1,1:].reshape(5,4,3)
    posed=fitted.points[12,1,1:].reshape(5,4,3)
    assert np.max(abs(angles(original)-angles(posed)))<15


def test_separate_breadth_and_depth_and_symmetric_default():
    d=scene()
    d['points'][:,1]=np.nan
    refs={'segments':[{'segment_id':0,'hands':{'left':{'front':[
        {'frame_index':i,'centers_px':80,'exterior_px':112} for i in (0,1,2)]}}}]}
    s=hm.fit_segment(d,references=refs)
    assert s.profiles[0]['palmBreadthRatio']==pytest.approx(1.4)
    assert s.profiles[0]['palmFrontSamples']==3
    assert s.profiles[0]['palmDepth']==pytest.approx(.4*s.profiles[0]['width'])
    assert s.profiles[1]['profileSource']=='symmetric'
    assert s.profiles[1]['lengths']==s.profiles[0]['lengths']
    # Same person's edge-on observations provide an independent thickness ratio.
    p=d['points']
    p[12:,:, :, [0,2]]=p[12:,:, :, [2,0]]
    refs['segments'][0]['hands']['left']['side']=[
        {'frame_index':i,'center_scale_px':80,'thickness_px':24} for i in (12,13,14)]
    s=hm.fit_segment(d,references=refs)
    assert s.profiles[0]['palmSideSamples']==3
    assert s.profiles[0]['palmDepth']==pytest.approx(.3*s.profiles[0]['width'])


def test_contact_hysteresis_honors_one_frame_touch_separation_and_mask():
    gap=np.array([.003,-.001,.001,.002,.003,-.001,.005,-.001])
    ok=np.array([1,1,1,1,1,1,1,0],bool)
    assert hm.touch_phases(gap,ok,.1).tolist()==[0,1,2,3,0,1,3,0]


def test_capsules_preserve_resolved_depth_order_without_closing_xy_gap():
    d=scene(5)
    p=d['points']
    # Offset otherwise coincident palms by a measured depth order.
    p[:,1]=p[:,0]+[.002,.002,-.012]
    p[2:,1,:,0]+=.35
    profiles=hm.profile(p,d['quality'],d['optics'],d['valid'])
    xy=p[...,:2].copy()
    original=p[:,0,0,2]-p[:,1,0,2]
    hm.contact_surfaces(p,np.zeros((5,2,21),bool),profiles,d['patches'],None)
    assert np.allclose(xy[:,:,0],p[:,:,0,:2])
    corrected=p[:,0,0,2]-p[:,1,0,2]
    assert np.all(corrected[:2]>original[:2])
    assert np.allclose(corrected[2:],original[2:])


def test_live_history_freezes_lengths_and_never_carries_over_cut():
    d=scene(45)
    c=raw_chunk(d)
    live=hm.LiveMotion()
    for i in range(45):
        live.append({k:v[i] for k,v in c.items()})
        if i==20:
            live.latest()
            fixed=list(live.fixed[0]['lengths'])
    current=live.latest()
    assert len(live.history)==32 and live.fixed[0]['lengths']==fixed
    assert current[0]['points'][8] is not None
    row={k:v[-1].copy() for k,v in c.items()}
    row['segment_id']=1
    row['timestamp_us']+=33_333
    row['frame_index']+=1
    live.append(row)
    assert len(live.history)==1 and live.fixed==[None,None]


def test_registered_front_surface_marks_support_and_releases_at_original_frame():
    data=scene(8)
    p=data['points']
    profiles=hm.profile(p,data['quality'],data['optics'],data['valid'])
    r=profiles[0]['width']*hm.PAD_DIAM[1]*.48*.83
    patches=data['patches'].copy()
    pad=p[:,0,7]*.35+p[:,0,8]*.65
    for i in (2,3,4):
        c=pad[i]+[0,0,-r*.92]
        patches[i,0]=c+np.array([[-.012,-.01,0],[.012,-.01,0],[0,.018,0]])
    # Keep depth registration disjoint from source XYZ before labeling support.
    no=np.zeros((len(p),2),bool)
    _,events=hm.contact_surfaces(p.copy(),np.zeros((len(p),2,21),bool),profiles,patches,no)
    assert not any(e['target']=='cheek-right' for frame in events for e in frame[0])
    _,events=hm.contact_surfaces(p.copy(),np.zeros((len(p),2,21),bool),profiles,patches)
    contact=[(i,e['phase']) for i,frame in enumerate(events) for e in frame[0]
             if e['target']=='cheek-right' and e['digit']==1]
    assert contact==[(2,'onset'),(3,'hold'),(4,'hold'),(5,'release')]


def test_single_camera_xy_does_not_support_contacts_in_depth():
    data=scene()
    c=raw_chunk(data)
    c['native_valid']=c['native_valid'].copy()
    c['native_valid'][...,2]=False
    c['native_xyz'][...,2]=0
    track=hm.build_motion([(c,None)])
    assert not any(contact for frame in range(len(data['frame'])) for h in track.frame(frame) if h
                   for contact in h['contacts'])


def test_long_take_solves_across_window_boundary_with_one_profile_and_same_contacts():
    data=scene(528)
    # A short gap crosses the solver window. Neither temporal support nor
    # calibrated proportions may restart when the bounded work buffer rolls.
    data['points'][511:513,0,6:9]=np.nan
    data['quality'][511:513,0,6:9]=0
    direct=hm.fit_segment(data)
    bounded=hm.fit_take(data,None)
    np.testing.assert_allclose(direct.points,bounded.points,atol=1e-10,equal_nan=True)
    assert np.array_equal(direct.inferred,bounded.inferred)
    assert direct.contacts==bounded.contacts


def test_opposing_tips_touch_without_a_false_grip_across_the_following_gap():
    data=scene(5)
    p=data['points']
    id=0
    left=p[:,id]
    center=np.array([-.15,.19,.09])
    for i in range(5):
        # The two apexes face one another, while their pulp centers sit farther apart.
        left[i,3]=center+[-.025,0,0]
        left[i,4]=center+[-.001,0,0]
        left[i,7]=center+[.025,0,0]
        left[i,8]=center+[.001 if i==2 else .016,0,0]
    profiles=hm.profile(p,data['quality'],data['optics'],data['valid'])
    _,events=hm.contact_surfaces(p,np.zeros((5,2,21),bool),profiles,data['patches'])
    found=[(i,e['kind'],e['phase']) for i,fr in enumerate(events) for e in fr[0]
           if e['target']=='self' and e['otherDigit']==1]
    assert (2,'tip-tip','onset') in found
    assert next(k for k,kind,phase in found if phase=='release')==3


@pytest.mark.parametrize('exception',[ConnectionAbortedError,ConnectionResetError,BrokenPipeError])
def test_changing_view_cancels_http_request_without_writing_a_second_response(exception):
    from unittest.mock import Mock
    from visualization_tools.lsa_tensor_studio.server import make_handler
    handler=make_handler(None)
    request=Mock()
    request.check_local.side_effect=exception()
    handler.do_GET(request)
    handler.do_POST(request)
    request.error_response.assert_not_called()
