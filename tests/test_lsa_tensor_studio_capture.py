from pathlib import Path
from threading import Event
from types import SimpleNamespace

import numpy as np
import pytest

from visualization_tools.lsa_tensor_studio import capture


def landmarks(count):
    return [
        SimpleNamespace(x=0.25, y=0.5, z=-0.3, visibility=0.8, presence=0.9)
        for _ in range(count)
    ]


def test_capture_keeps_xy_projection_and_independent_depth_masks():
    face = landmarks(468)
    face[0].z = None
    result = SimpleNamespace(
        face_landmarks=face,
        pose_landmarks=landmarks(33),
        left_hand_landmarks=landmarks(21),
        right_hand_landmarks=[],
        pose_world_landmarks=landmarks(33),
        left_hand_world_landmarks=landmarks(21),
        right_hand_world_landmarks=[],
        face_blendshapes=[SimpleNamespace(category_name="jawOpen", score=0.3)],
    )
    row = capture.landmark_row(result, (100, 100), (10, 20, 50, 80))
    np.testing.assert_allclose(row["native_xyz"][33], [0.2, 0.5, 0.0])
    assert row["native_valid"][33].tolist() == [True, True, False]
    assert row["point_usable"][33]
    assert not row["native_valid"][33 + 468:511].any()
    assert row["native_valid"][511:532].all()
    assert not row["native_valid"][532:].any()
    np.testing.assert_allclose(row["hand_world_xyz"][0, 0], [0.25, 0.5, -0.3])
    assert row["score_valid"][:33].all()
    assert not row["score_valid"][33:].any()
    jaw = capture.BLENDSHAPES.index("jawOpen")
    assert row["face_blendshapes"][jaw] == pytest.approx(0.3)
    assert row["face_blendshapes_valid"].sum() == 1


def test_ffmpeg_preserves_variable_pts(tmp_path):
    import subprocess

    ffmpeg = capture.find_ffmpeg()
    if ffmpeg is None:
        pytest.skip("FFmpeg local no disponible")
    path = tmp_path / "variable.mkv"
    subprocess.run(
        [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi",
            "-i", "color=c=red:s=32x24:r=25", "-frames:v", "3",
            "-vf", r"settb=1/1000,setpts=if(eq(N\,0)\,0\,if(eq(N\,1)\,100\,300))",
            "-fps_mode", "passthrough", "-enc_time_base", "1/1000",
            "-c:v", "ffv1", str(path),
        ],
        check=True,
    )
    frames = list(capture.video_frames(path))
    assert [frame.index for frame in frames] == [0, 1, 2]
    assert [frame.timestamp_us for frame in frames] == [0, 100000, 300000]
    assert [(frame.pts, frame.time_base_num, frame.time_base_den) for frame in frames] == [
        (0, 1, 1000), (100, 1, 1000), (300, 1, 1000),
    ]
    assert all(frame.bgr.shape == (24, 32, 3) and frame.time_valid for frame in frames)


def test_missing_video_is_reported_before_decode(tmp_path):
    with pytest.raises(FileNotFoundError):
        next(capture.video_frames(Path(tmp_path / "missing.mp4")))


def test_camera_has_monotonic_read_clock_and_releases_on_stop(monkeypatch):
    stopped = Event()
    released = Event()
    driver = SimpleNamespace(
        isOpened=lambda: True,
        read=lambda: (True, np.zeros((8, 8, 3), dtype=np.uint8)),
        release=released.set,
    )
    monkeypatch.setattr(capture.cv2, "VideoCapture", lambda index: driver)
    timestamps = iter((1000, 2000, 4000))
    monkeypatch.setattr(capture, "monotonic_ns", lambda: next(timestamps))
    frames = capture.camera_frames(0, stopped)
    one, two = next(frames), next(frames)
    assert [(f.index, f.timestamp_us) for f in (one, two)] == [(0, 1), (1, 3)]
    assert all(f.clock_source == "camera_monotonic" and f.pts is None for f in (one, two))
    stopped.set()
    with pytest.raises(StopIteration):
        next(frames)
    assert released.is_set()


def test_video_with_rotation_metadata_uses_oriented_dimensions(tmp_path):
    import subprocess

    ffmpeg = capture.find_ffmpeg()
    if ffmpeg is None:
        pytest.skip("FFmpeg local no disponible")
    source = tmp_path / "original.mp4"
    rotated = tmp_path / "rotated.mp4"
    options = [ffmpeg, "-hide_banner", "-loglevel", "error"]
    subprocess.run(
        options + ["-f", "lavfi", "-i", "color=blue:s=48x32:r=10",
                   "-frames:v", "2", "-c:v", "mpeg4", str(source)],
        check=True,
    )
    subprocess.run(
        options + ["-display_rotation:v:0", "90", "-i", str(source), "-c", "copy", str(rotated)],
        check=True,
    )
    frames = list(capture.video_frames(rotated))
    assert [frame.bgr.shape for frame in frames] == [(48, 32, 3), (48, 32, 3)]
    assert [frame.timestamp_us for frame in frames] == [0, 100000]


def test_tasks_does_not_read_an_empty_packet_or_discard_other_regions():
    from mediapipe.framework.formats import landmark_pb2
    from mediapipe.tasks.python.vision import holistic_landmarker as holistic

    right_hand = landmark_pb2.NormalizedLandmarkList()
    right_hand.landmark.extend(
        landmark_pb2.NormalizedLandmark(x=0.4, y=0.5, z=0.1) for _ in range(21)
    )
    packets = {
        holistic._FACE_LANDMARKS_STREAM_NAME: holistic.packet_module.Packet(),
        holistic._LEFT_HAND_LANDMARKS_STREAM_NAME: holistic.packet_module.Packet(),
        holistic._RIGHT_HAND_LANDMARKS_STREAM_NAME: holistic.packet_creator.create_proto(right_hand),
        holistic._FACE_BLENDSHAPES_STREAM_NAME: holistic.packet_module.Packet(),
    }
    result = capture.read_tasks_01014_outputs(holistic, packets)
    row = capture.landmark_row(result, (100, 100), (0, 0, 100, 100))
    assert row["observed_group_counts"].tolist() == [0, 0, 0, 21]
    assert not row["native_valid"][33:532].any()
    assert row["point_usable"][532:].all()
    assert not row["face_blendshapes_valid"].any()
