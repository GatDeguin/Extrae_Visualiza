import numpy as np
import pytest

from visualization_tools.lsa_tensor_studio.tensors import bipartite_relations, convert, topology


def points(timestamps=(0, 100_000, 300_000)):
    count = len(timestamps)
    values = {
        "native_xyz": np.zeros((count, 553, 3), dtype=np.float32),
        "native_valid": np.zeros((count, 553, 3), dtype=bool),
        "point_usable": np.zeros((count, 553), dtype=bool),
        "timestamp_us": np.asarray(timestamps, dtype=np.int64),
        "frame_index": np.arange(count),
        "time_valid": np.ones(count, dtype=bool),
        "segment_id": np.zeros(count, dtype=np.int32),
        "image_size": np.tile((100, 100), (count, 1)),
    }
    for index, xy in {12: (.2, .5), 11: (.4, .5), 23: (.4, .7), 24: (.2, .7)}.items():
        put(values, index, xy)
    return values


def put(values, index, xy):
    values["native_xyz"][:, index, :2] = xy
    values["native_valid"][:, index, :2] = True
    values["point_usable"][:, index] = True


def test_topology_preserves_native_slots_and_has_bilateral_subregions():
    layout = topology()
    assert layout["point_count"] == 553
    assert layout["regions"]["pose"] == list(range(33))
    assert layout["regions"]["hand_left"] == list(range(511, 532))
    assert layout["regions"]["hand_right"] == list(range(532, 553))
    assert len(layout["regions"]["face"]) == 478
    assert len(layout["regions"]["iris_left"]) == 5
    assert len(layout["regions"]["iris_right"]) == 5
    assert set(layout["regions"]["eye_left"]).isdisjoint(layout["regions"]["eye_right"])
    for region, edges in layout["edges"].items():
        assert all(a in layout["regions"][region] and b in layout["regions"][region] for a, b in edges)


def test_integrates_unequal_samples_and_never_invents_depth():
    values = points()
    put(values, 511, ((.3, .4), (.7, .4), (.9, .4)))
    tensors, spaces = convert(values)
    assert tensors["point_signing_valid"][:, 511].all()
    assert not values["native_valid"][:, 511, 2].any()
    np.testing.assert_allclose(tensors["point_signing_xy"][:, 511, 0], (0, 2, 3), atol=1e-6)
    series = spaces["energy"]["series"].index("movement_hand_left")
    assert not tensors["energy_valid"][0, :, series].any()
    assert tensors["energy_integral"][2, 1, series] == pytest.approx(45)
    assert tensors["energy_integral"][2, 0, series] == pytest.approx(3)
    assert tensors["energy"][2, 1, series] == pytest.approx(150)
    assert tensors["energy_coverage"][2, 1, series] == pytest.approx(1 / 21)


def test_cut_contains_no_preceding_motion_and_preserves_image_with_degenerate_torso():
    values = points()
    put(values, 511, ((.3, .4), (.7, .4), (.9, .4)))
    values["segment_id"][2] = 1
    values["native_xyz"][2, 11] = values["native_xyz"][2, 12]
    tensors, spaces = convert(values)
    series = spaces["energy"]["series"].index("movement_hand_left")
    assert not tensors["energy_valid"][2, :, series].any()
    assert not tensors["point_signing_valid"][2, 511].any()
    assert tensors["point_image_valid"][2, 511].all()


def test_directed_relation_can_remain_valid_without_a_body_frame():
    values = points()
    put(values, 511, (.2, .4))
    put(values, 532, (.7, .5))
    values["point_usable"][:, :33] = False
    tensors, spaces = convert(values)
    edge = next(i for i, item in enumerate(spaces["relations"]["edges"])
                if (item["source"], item["target"]) == (511, 532))
    assert np.all(tensors["relation_image_valid"][:, edge, :3])
    np.testing.assert_allclose(tensors["relation_image"][:, edge, :2], ((.5, .1),) * 3, atol=1e-6)
    assert not tensors["relations_valid"][:, edge].any()


def test_prefix_is_causal_and_time_gap_never_produces_a_derivative():
    values = points((0, 40_000, 80_000, 120_000, 160_000))
    put(values, 511, ((.4, .4), (.42, .4), (.44, .4), (.46, .4), (.48, .4)))
    values["time_valid"][3] = False
    all_tensors, spaces = convert(values)
    prefix_tensors, _ = convert({name: array[:3] for name, array in values.items()})
    for name in spaces["temporal_arrays"]:
        np.testing.assert_array_equal(all_tensors[name][:3], prefix_tensors[name], err_msg=name)
    assert not all_tensors["point_signing_velocity_valid"][3:, 511].any()
    assert all(np.isfinite(array).all() for array in all_tensors.values())


def test_block_reconversion_agrees_with_full_clip_and_preserves_lagged_covariance():
    values = points(np.arange(41) * 50_000)
    index = np.arange(41)
    motion = .5 + .05 * np.sin(index / 3)
    delayed = np.r_[motion[:1], motion[:-1]]
    put(values, 511, np.column_stack((motion, np.full_like(motion, .42))))
    put(values, 532, np.column_stack((delayed, np.full_like(delayed, .45))))
    entire, spaces = convert(values)
    start, split = 8, 26
    clip, _ = convert({name: item[start:] for name, item in values.items()})
    for name in spaces["temporal_arrays"]:
        np.testing.assert_allclose(entire[name][split:], clip[name][split - start:], atol=1e-6, err_msg=name)
    assert entire["lagged_covariance_support"][-1, 2, 0, 1] > 5
    assert entire["lagged_covariance"][-1, 2, 0, 1, 0, 0] > 0
    assert not entire["lagged_covariance_valid"][0].any()


def test_aspect_ratio_bipartite_and_strided_clock_are_explicit():
    values = points((0, 50_000, 100_000))
    values["frame_index"][:] = (0, 2, 4)
    values["frame_step"] = np.full(3, 2)
    values["sample_aspect_num"] = np.full(3, 2)
    values["sample_aspect_den"] = np.ones(3)
    put(values, 511, (.2, .4))
    put(values, 532, (.7, .6))
    tensors, _ = convert(values)
    assert tensors["good_transition"].tolist() == [False, True, True]
    point = tensors["point_image_xy"]
    mask = tensors["point_image_valid"]
    forward, _ = bipartite_relations(point, mask, [511], [532])
    reverse, _ = bipartite_relations(point, mask, [532], [511])
    np.testing.assert_allclose(forward[0, 0, 0], [.5, .1, np.sqrt(.26)], atol=1e-7)
    np.testing.assert_allclose(forward[..., :2], -reverse[..., :2], atol=1e-7)
    np.testing.assert_allclose(forward[..., 2], reverse[..., 2], atol=1e-7)
    np.testing.assert_allclose(tensors["point_source_pixels"][0, 532], [70, 60], atol=1e-6)


def test_world_hands_are_derived_locally_and_keep_independent_origins():
    values = points()
    world = np.zeros((3, 2, 21, 3), dtype=np.float32)
    observed = np.zeros_like(world, dtype=bool)
    for side, offset in ((0, 511), (1, 532)):
        for site, xyz in {0: (0, 0, 0), 5: (0, 1, 0), 9: (1, 0, 0),
                          17: (0, -1, 0), 8: (2, 0, 1)}.items():
            put(values, offset + site, (.3 + side * .25, .4))
            world[:, side, site] = xyz
            observed[:, side, site] = True
    values["hand_world_xyz"] = world
    values["hand_world_valid"] = observed
    first, _ = convert(values)
    values["hand_world_xyz"][:, 1] += [4, 7, 3]
    translated, spaces = convert(values)
    np.testing.assert_array_equal(first["relations"], translated["relations"])
    np.testing.assert_array_equal(first["hand_right_local_xyz"], translated["hand_right_local_xyz"])
    assert spaces["world"]["hand_right_local_xyz"]["inter_region"] is False
    assert first["hand_right_local_xyz_valid"][:, 8].all()
    assert not first["hand_right_local_xyz_valid"][:, 7].any()
