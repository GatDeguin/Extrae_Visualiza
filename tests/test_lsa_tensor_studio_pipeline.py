import io
import json
import threading
import urllib.error
import urllib.request
import zipfile
from http.cookiejar import CookieJar
from http.server import ThreadingHTTPServer
from ipaddress import IPv4Network

import numpy as np
import pytest

from visualization_tools.lsa_tensor_studio import jobs, packages
from visualization_tools.lsa_tensor_studio import library, subtitles
from visualization_tools.lsa_tensor_studio.server import StudioData, WifiAccess, create_server, make_handler, wifi_binding


def sample_row(index):
    xyz = np.zeros((553, 3), dtype=np.float32)
    xyz[11, :2], xyz[12, :2] = [0.65, 0.5], [0.35, 0.5]
    xyz[23, :2], xyz[24, :2] = [0.60, 0.75], [0.40, 0.75]
    xyz[511, :2] = [0.52 + 0.03 * np.sin(index / 3), 0.5]
    usable = np.zeros(553, dtype=bool)
    usable[[11, 12, 23, 24, 511]] = True
    native_valid = np.zeros_like(xyz, dtype=bool)
    native_valid[usable, :2] = True
    return {
        "native_xyz": xyz, "native_valid": native_valid, "point_usable": usable,
        "image_size": np.asarray([640, 360], np.int32), "timestamp_us": np.int64(40_000 * index),
        "frame_index": np.int64(index), "segment_id": np.int32(0), "time_valid": np.bool_(True),
    }


def prepare(root, count, options=None, item_id="test-clip"):
    writer = packages.PointWriter(root, item_id, "Clip de prueba", {"identity": {}}, options or {})
    try:
        for i in range(count):
            writer.append(sample_row(i))
        return writer.publish()
    finally:
        writer.discard()


@pytest.mark.parametrize("wifi", [False, True])
def test_library_and_clock_on_desktop_and_wifi(tmp_path, wifi):
    legacy = prepare(tmp_path, 3)
    path = prepare(tmp_path, 3, item_id="sign-clip")
    package = packages.Package(path)
    jobs.write_dataset(path, package.data, {"clip_id": "054_008_003", "text": "Aterrizar",
                       "split": "dev", "provenance": "repos_train_video_manifest"})
    jobs.convert_package(path)
    # Legacy LSA64 pairs used the same target_unit as translation.
    assert library.descriptor(package)["participant"] == "008"
    assert subtitles.get_subtitles(package)["cues"] == []
    indexed = {"package_id": path.name, "points_sha256": package.data["points_sha256"],
               "corpus": "LSA64", "split": "dev", "participant": 8, "repetition": 3,
               "task": "isolated_sign", "text": "Aterrizar", "private_path": str(tmp_path)}
    with pytest.raises(ValueError, match="texto"):
        library.descriptor(package, {**indexed, "text": "Opaco"})
    packages.write_json(tmp_path / "library.jsonl", indexed)
    data = StudioData(jobs.JobRunner(tmp_path))
    access = WifiAccess(IPv4Network("127.0.0.1/32")) if wifi else None
    with ThreadingHTTPServer(("127.0.0.1", 0), make_handler(data, access)) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .02})
        thread.start()
        url = f"http://127.0.0.1:{server.server_port}"
        web = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))

        def read(route):
            with web.open(url + route, timeout=5) as response:
                return json.load(response)
        try:
            if wifi:
                with pytest.raises(urllib.error.HTTPError) as denied:
                    read("/api/library")
                assert denied.value.code == 403
                with web.open(url + "/acceso?clave=" + access.key + "&dataset=lsa64", timeout=5) as response:
                    assert response.url == url + "/?dataset=lsa64"
            cards = read("/api/library")["packages"]
            assert {card["id"] for card in cards} == {legacy.name, path.name}
            assert "private_path" not in str(cards) and str(tmp_path) not in str(cards)
            ref = next(item["library"] for item in cards if item["id"] == path.name)
            assert (ref["official_split"], ref["participant"], ref["text"]) == ("dev", 8, "Aterrizar")
            card = read("/api/package?id=sign-clip")
            assert card["library"] == ref and card["timestamps_us"] == [0, 40000, 80000]
            assert read("/api/frame?id=sign-clip&index=1")["timestamp_us"] == 40000
            assert read("/api/subtitles?id=sign-clip")["cues"] == []
            assert read("/api/tensor-index?id=sign-clip")["arrays"]
            assert "packages" not in read("/api/state?summary=1")
            if wifi:
                assert "source" not in card
            subtitles.attach_subtitles(package, "1\n00:00:00,000 --> 00:00:01,000\nPista real", "srt")
            assert read("/api/subtitles?id=sign-clip")["cues"][0]["text"] == "Pista real"
        finally:
            server.shutdown()
            thread.join()
            data.preview.close()


def test_avatar_blocks_preserve_clock_masks_and_optional_relations_across_chunks(tmp_path, monkeypatch):
    monkeypatch.setattr(packages, "CHUNK_FRAMES", 2)
    path = prepare(tmp_path, 5)
    jobs.convert_package(path)
    studio = StudioData(jobs.JobRunner(tmp_path))
    package = studio.package(path.name)
    for links in (False, True):
        body = studio.avatar_frames(package, 1, 4, links=links)
        size = int.from_bytes(body[:4], "little")
        header = json.loads(body[4:4 + size])
        assert header["version"] == 1
        edges = header["edges"]
        assert bool(edges) == links
        floats = np.frombuffer(body, "<f4", offset=4 + size).reshape(3, -1)
        for index, (meta, record) in enumerate(zip(header["frames"], floats), start=1):
            full = studio.frame(package, index)
            assert meta.pop("world") is False
            assert meta == {key: full[key] for key in meta}
            xyz = record[:553 * 3].reshape(553, 3)
            np.testing.assert_equal(xyz[511, :2], full["xy"][511])
            assert np.isnan(xyz[511, 2]) and np.isnan(xyz[0]).all()
            if links:
                observed = [(a, b, value) for (a, b), value in zip(edges, record[553 * 3:]) if np.isfinite(value)]
                assert observed == [(e["source"], e["target"], e["value"]) for e in full["relations"]]
    for start, end in ((-1, 2), (2, 2), (2, 6), (0, 17)):
        with pytest.raises(ValueError):
            studio.avatar_frames(package, start, end)


def test_tensor_blocks_preserve_causal_windows_and_interval(tmp_path, monkeypatch):
    root = tmp_path / "studio"
    monkeypatch.setattr(packages, "CHUNK_FRAMES", 5)
    chunked = prepare(root, 24, item_id="chunked")
    monkeypatch.setattr(packages, "CHUNK_FRAMES", 256)
    full = prepare(root, 24, item_id="full")
    jobs.convert_package(chunked)
    jobs.convert_package(full)
    studio = StudioData(jobs.JobRunner(root))
    chopped, whole = map(studio.package, ("chunked", "full"))
    curve = studio.curves(chopped)
    comparison = studio.curves(whole)
    assert curve["indices"] == list(range(24))
    assert curve["timestamps_us"] == [40_000 * i for i in range(24)]
    for key in ("energy", "energy_coverage"):
        aa = np.asarray(curve[key], dtype=float)
        bb = np.asarray(comparison[key], dtype=float)
        np.testing.assert_allclose(aa, bb, equal_nan=True, atol=1e-6)
    frame = studio.frame(chopped, 6)
    assert frame["native_xyz"][511][2] is None
    assert frame["xy"][511] is not None
    data = io.BytesIO()
    studio.interval(chopped, 4, 7, data)
    with zipfile.ZipFile(data) as archive:
        receipt = json.loads(archive.read("interval.json"))
        assert [(b["start"], b["end"]) for b in receipt["blocks"]] == [(4, 5), (5, 7)]
        arrays = np.load(io.BytesIO(archive.read(receipt["blocks"][1]["points"])), allow_pickle=False)
        assert arrays["frame_index"].tolist() == [5, 6]
        assert arrays["timestamp_us"].tolist() == [200_000, 240_000]
        assert "spaces.json" in archive.namelist()


def test_corrupt_package_and_dataset_literal(tmp_path):
    path = prepare(tmp_path, 3)
    package = packages.Package(path, verify=True)
    text = "¿Hay agua?  Sí."
    jobs.write_dataset(path, package.data, {"text": text})
    assert json.loads((path / "dataset.jsonl").read_text(encoding="utf-8"))["text"] == text
    with (path / package.data["chunks"][0]["file"]).open("ab") as archive:
        archive.write(b"unexpected")
    with pytest.raises(ValueError, match="alterado"):
        packages.Package(path, verify=True)


def test_batch_reuses_completed_and_indicates_failures(tmp_path, monkeypatch):
    ok = tmp_path / "video.mp4"
    ok.write_bytes(b"test")
    out = tmp_path / "packages"

    def simulate(mode, item, root, model, profile, stop, progress, live):
        path = root / "test-clip"
        if path.is_dir():
            return path, True
        return prepare(root, 3), False

    monkeypatch.setattr(jobs, "run_capture", simulate)
    runner = jobs.JobRunner(out)
    request = {"mode": "batch", "paths": [str(ok), str(tmp_path / "absent.mp4")], "convert": False}
    for expected in ("complete", "reused"):
        runner.start(request)
        runner.thread.join(timeout=10)
        report = runner.state()["job"]
        assert report["state"] == "partial"
        assert [result["state"] for result in report["results"]] == [expected, "error"]


def test_loopback_api_frame_download_and_origin(tmp_path):
    path = prepare(tmp_path, 3)
    server, data = create_server(jobs.JobRunner(tmp_path), 0)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}"
    try:
        with urllib.request.urlopen(url + f"/api/frame?id={path.name}&index=1", timeout=5) as response:
            frame = json.load(response)
            assert frame["timestamp_us"] == 40_000
            assert frame["native_xyz"][511][2] is None
        with urllib.request.urlopen(url + f"/api/download?id={path.name}&file=points", timeout=5) as response:
            archive = zipfile.ZipFile(io.BytesIO(response.read()))
            assert "keypoints.npz" in archive.namelist()
        request = urllib.request.Request(url + "/api/stop", data=b"{}", headers={
            "Content-Type": "application/json", "Origin": "https://example.org",
        })
        with pytest.raises(urllib.error.HTTPError) as mismatch:
            urllib.request.urlopen(request, timeout=5)
        assert mismatch.value.code == 403
    finally:
        server.shutdown()
        server.server_close()
        data.preview.close()
        thread.join(timeout=5)


def test_wifi_view_requires_key_and_limits_the_browser_to_saved_packages(tmp_path):
    path = prepare(tmp_path, 3)
    data = StudioData(jobs.JobRunner(tmp_path))
    access = WifiAccess(IPv4Network("127.0.0.1/32"))
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(data, access))
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}"
    browser = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    try:
        with browser.open(url, timeout=5) as response:
            assert b"Clave de acceso" in response.read()
        with pytest.raises(urllib.error.HTTPError) as denied:
            browser.open(url + "/api/state", timeout=5)
        assert denied.value.code == 403
        link = f"{url}/acceso?clave={access.key}&package={path.name}&view=avatar"
        with browser.open(link, timeout=5) as response:
            assert response.url == f"{url}/?package={path.name}&view=avatar"
            assert response.headers["Referrer-Policy"] == "no-referrer"
            assert b'<body class="wifi-view">' in response.read()
        for asset, header in (("assets/manus/left.glb", b"glTF"), ("assets/manus/right.glb", b"glTF"),
                              ("manus-lod.js", b"import"), ("manus-skin.js", b"import")):
            with browser.open(f"{url}/{asset}", timeout=5) as response:
                assert header in response.read(512)
        with browser.open(url + "/api/state", timeout=5) as response:
            card, = json.load(response)["packages"]
            assert card["frames"] == 3 and "source" not in card
        with browser.open(f"{url}/api/frame?id={path.name}&index=1", timeout=5) as response:
            assert json.load(response)["timestamp_us"] == 40_000
        with browser.open(f"{url}/api/avatar-frames?id={path.name}&start=1&end=3", timeout=5) as response:
            assert response.headers.get_content_type() == "application/octet-stream"
            body = response.read()
            info = json.loads(body[4:4 + int.from_bytes(body[:4], "little")])
            assert [f["timestamp_us"] for f in info["frames"]] == [40_000, 80_000]
        with pytest.raises(urllib.error.HTTPError) as denied:
            browser.open(url + "/api/stop", data=b"{}", timeout=5)
        assert denied.value.code == 403
        with pytest.raises(urllib.error.HTTPError) as denied:
            browser.open(f"{url}/api/download?id={path.name}&file=manifest", timeout=5)
        assert denied.value.code == 403
        rebinding = urllib.request.Request(url + "/api/state", headers={"Host": "other.example"})
        with pytest.raises(urllib.error.HTTPError) as denied:
            browser.open(rebinding, timeout=5)
        assert denied.value.code == 403
    finally:
        server.shutdown()
        server.server_close()
        data.preview.close()
        thread.join(timeout=5)


def test_wifi_binding_is_scoped_to_a_private_network():
    address, access = wifi_binding("192.168.1.38/24")
    assert address == "192.168.1.38"
    assert access.network == IPv4Network("192.168.1.0/24")
    assert access.accepts_key(access.key)
    assert not access.accepts_key("ajena")
    for target in ("0.0.0.0", "8.8.8.8", "127.0.0.1", "192.168.1.38/8"):
        with pytest.raises(ValueError):
            wifi_binding(target)


def test_wifi_can_keep_previous_session_during_a_viewer_reload(monkeypatch):
    monkeypatch.setenv("LSA_STUDIO_WIFI_KEY", "A" * 32)
    _, access = wifi_binding("192.168.1.38/24")
    assert access.accepts_key("A" * 32)
    monkeypatch.setenv("LSA_STUDIO_WIFI_KEY", "invalid")
    with pytest.raises(ValueError):
        wifi_binding("192.168.1.38/24")

def test_tensor_explorer_uses_explicit_masks_and_directed_matrices(tmp_path):
    path = prepare(tmp_path, 3)
    jobs.convert_package(path)
    studio = StudioData(jobs.JobRunner(tmp_path))
    package = studio.package(path.name)
    catalog = studio.tensor_catalog(package)
    assert any(item["name"] == "points:native_xyz" and item["shape"] == [3, 553, 3] for item in catalog["arrays"])
    assert any(item["name"] == "energy" and item["shape"][0] == 3 for item in catalog["arrays"])
    native = studio.tensor_slice(package, 1, "points:native_xyz", 0)
    assert native["slice_shape"] == [553, 3]
    assert native["valid"][511 * 3:511 * 3 + 3] == [True, True, False]
    assert native["values"][511 * 3 + 2] is None
    left_right = studio.tensor_matrix(package, 1, "hand_left", "shoulders", "dx")
    right_left = studio.tensor_matrix(package, 1, "shoulders", "hand_left", "dx")
    left = np.asarray(left_right["values"], dtype=float).reshape(left_right["shape"])
    right = np.asarray(right_left["values"], dtype=float).reshape(right_left["shape"])
    assert np.isfinite(left[0]).all()
    np.testing.assert_allclose(left, -right.T, equal_nan=True)


def test_subtitle_api_maps_reference_and_retains_it_when_attaching(tmp_path):
    path = prepare(tmp_path, 4)
    package = packages.Package(path)
    jobs.write_dataset(path, package.data, {"text": "Referencia publicada.", "published_spans": [[1, 3]]})
    server, data = create_server(jobs.JobRunner(tmp_path), 0)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}/api/subtitles?id={path.name}"
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            track = json.load(response)
        assert track["source"] == "published"
        assert track["cues"] == [{"start_us": 40_000, "end_us": 120_000, "text": "Referencia publicada."}]
        payload = {"text": "1\n00:00:00,025 --> 00:00:00,140\nPrimer texto.\n", "format": "srt",
                   "offset_ms": 10, "name": "ejemplo.srt"}
        request = urllib.request.Request(url, data=packages.canonical(payload),
                                         headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=5) as response:
            assert json.load(response)["cues"][0]["start_us"] == 35_000
        with urllib.request.urlopen(url, timeout=5) as response:
            attached = json.load(response)
        assert attached["source"] == "attached"
        assert attached["cues"][0]["text"] == "Primer texto."
        assert json.loads((path / "dataset.jsonl").read_text(encoding="utf-8"))["text"] == "Referencia publicada."
    finally:
        server.shutdown()
        server.server_close()
        data.preview.close()
        thread.join(timeout=5)
