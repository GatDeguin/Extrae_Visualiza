import numpy as np

from visualization_tools.lsa_tensor_studio.hand_appearance import measure, section_edges


def test_two_edges_survive_lighting_gradient_and_colour_cast():
    axis = np.arange(-24,25)
    for pigment, exterior in [((125,150,138),(180,125,141)), ((91,141,137),(148,154,116))]:
        strip = np.tile(exterior,(49,1)).astype(float)
        strip[abs(axis)<=10] = pigment
        strip[abs(axis)<=10,0] += np.linspace(-19,23,21)
        lo,hi,quality=section_edges(strip)
        assert abs((hi-lo)-21)<1
        assert quality>.5


def test_one_sided_or_flat_regions_supply_no_false_width_or_nail():
    strip=np.tile((145,148,137),(49,1)).astype(float)
    assert section_edges(strip) is None
    strip[:10]=(55,126,129)
    assert section_edges(strip) is None
    frame={'native_xyz':np.zeros((553,3)),'point_usable':np.zeros(553,dtype=bool)}
    result=measure(np.full((160,200,3),110,np.uint8),frame)
    assert result.shape==(2,5,5) and not result.any()
