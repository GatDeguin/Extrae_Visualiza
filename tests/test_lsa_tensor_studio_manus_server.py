import base64
import hashlib
import http.client
import json
import re
import threading
from contextlib import ExitStack
from http.server import ThreadingHTTPServer
from ipaddress import IPv4Network

import pytest

from visualization_tools.lsa_tensor_studio import jobs
from visualization_tools.lsa_tensor_studio import server as studio_server


def test_local_viewer_accepts_parallel_module_requests_at_startup(tmp_path):
    server, data = studio_server.create_server(jobs.JobRunner(tmp_path), port=0)
    with server, ExitStack() as clients:
        clients.callback(data.preview.close)
        requests = []
        for name in ("app.js", "studio-bridge.js", "viewer.js", "tensor-view.js", "library-view.js",
                     "model3d.js", "face-anatomy.js", "pose-derivatives.js", "hand-reconstruction.js",
                     "body-anatomy.js", "hand-kinematics.js", "anthropometry.js"):
            connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=2)
            clients.callback(connection.close)
            connection.request("GET", "/" + name)
            requests.append(connection)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            for connection in requests:
                with connection.getresponse() as response:
                    assert response.status == 200
                    assert response.read()
        finally:
            server.shutdown()
            thread.join()


@pytest.fixture(params=["escritorio", "wifi"])
def viewer(request, tmp_path):
    data = studio_server.StudioData(jobs.JobRunner(tmp_path))
    wifi = studio_server.WifiAccess(IPv4Network("127.0.0.1/32")) if request.param == "wifi" else None
    with ThreadingHTTPServer(("127.0.0.1", 0), studio_server.make_handler(data, wifi)) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        cookie = {}

        def get(path, *, authenticated=True):
            connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            try:
                connection.request("GET", path, headers=cookie if authenticated else {})
                response = connection.getresponse()
                return response.status, response.headers, response.read()
            finally:
                connection.close()

        try:
            if wifi:
                status, headers, _ = get("/acceso?clave=" + wifi.key)
                assert status == 303
                cookie["Cookie"] = headers["Set-Cookie"].split(";", 1)[0]
            yield get, bool(wifi)
        finally:
            server.shutdown()
            thread.join()
            data.preview.close()


def test_studio_documents_and_permissions(viewer):
    get, wifi = viewer
    if wifi:
        for path in ["/manus-estudio/index.html", "/manus-estudio/assets/poses.json", "/studio-bridge.js"]:
            assert get(path, authenticated=False)[0] == 403
    assert "frame-ancestors 'none'" in get("/")[1]["Content-Security-Policy"]
    for name in ["index.html?lsa=1", "", "manos.html", "personajes/"]:
        status, headers, document = get("/manus-estudio/" + name)
        assert status == 200
        assert headers.get_content_type() == "text/html"
        assert "frame-ancestors 'self'" in headers["Content-Security-Policy"]
        text = document.decode("utf-8").replace("\r\n", "\n")
        script, = re.findall(r'<script(?: type="importmap")?>(.*?)</script>', text, re.S)
        digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode("ascii")
        assert f"'sha256-{digest}'" in headers["Content-Security-Policy"]


def test_studio_assets_and_media_types(viewer):
    get, _ = viewer
    status, _, body = get("/manus-estudio/proyecto.json")
    assert status == 200
    files = json.loads(body)["files"]
    assert "index.html" in files and "personajes/contract.mjs" in files
    expected = {
        "/studio-bridge.js": "text/javascript",
        "/manus-estudio/vendor/three.module.min.js": "text/javascript",
        "/manus-estudio/personajes/contract.mjs": "text/javascript",
        "/manus-estudio/assets/left-thickness.bin": "application/octet-stream",
        "/manus-estudio/assets/wardrobe-female.glb": "model/gltf-binary",
        "/manus-estudio/assets/avatar-estudio.jpg": "image/jpeg",
    }
    for path, mime in expected.items():
        status, headers, body = get(path)
        assert status == 200
        assert headers.get_content_type() == mime
        assert int(headers["Content-Length"]) == len(body) > 0
        if mime == "model/gltf-binary":
            assert body.startswith(b"glTF")
    assert get("/manus-estudio/atlas-no-publicado.js")[0] == 404


def test_full_catalog_is_local_and_uses_the_viewer_session(viewer):
    get, wifi = viewer
    html = "/explorar/?dataset=lsa64"
    if wifi:
        assert get(html, authenticated=False)[0] == 403
    assert b"corpus-panel" in get(html)[2]
    web = "/explorar/visualization_tools/lsa_tensor_studio/web/"
    for local, shared in [("studio-bridge.js", "/studio-bridge.js"),
                          ("manus-estudio/contract-placeholder", None),
                          ("vendor/three/three.module.min.js", "/vendor/three/three.module.min.js")]:
        if shared:
            assert get(web+local)[2] == get(shared)[2]
        else:
            assert get(web+local)[0] == 404
    assert get("/explorar/pages/corpus-browser.mjs")[1].get_content_type() == "text/javascript"
    assert get("/explorar/safari_prototype/site/vendor/mediapipe/wasm/vision_wasm_internal.wasm")[1].get_content_type() == "application/wasm"
    assert get("/explorar/pages/../README.md")[0] == 404
    assert get(web + "api/state")[0] == 404


def test_only_files_in_studio_manifest_are_served(tmp_path, monkeypatch):
    studio = tmp_path / "manus-estudio"
    studio.mkdir()
    (studio / "proyecto.json").write_text(json.dumps({"files": ["publicado.js"]}), encoding="utf-8")
    for name in ["publicado.js", "borrador.js"]:
        (studio / name).write_text("", encoding="utf-8")
    monkeypatch.setattr(studio_server, "WEB", tmp_path)
    assert studio_server.manus_file("publicado.js") == studio / "publicado.js"
    with pytest.raises(FileNotFoundError):
        studio_server.manus_file("borrador.js")
