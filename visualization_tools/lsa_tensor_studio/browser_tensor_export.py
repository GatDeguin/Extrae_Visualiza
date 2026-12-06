"""Create a portable H553 package with the same NumPy conversion as Studio."""

from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import zipfile

from . import browser_capture, packages
from .tensor_generation import convert_package


MAX_PORTABLE_BYTES = 256 * 1024**2


def archive_browser_capture(capture_path, output_path, *, proof=None, progress=lambda stage, count: None):
    """Export one package. Native proof is produced by the live browser verifier."""
    output = Path(output_path)
    with TemporaryDirectory(prefix="lsa-tensor-") as work:
        root = Path(work)
        path = Path(capture_path)
        on_frame = lambda count: progress("points", count)
        if proof is None:
            folder = browser_capture.import_capture(path, root, progress=on_frame)
        else:
            folder = browser_capture.import_verified_web_capture(path, root, proof, progress=on_frame)
        index = convert_package(folder, progress=lambda count: progress("tensors", count))
        package = packages.Package(folder, verify=True)
        generation = index["directory"]
        names = ["manifest.json", *(part["file"] for part in package.data["chunks"]), "derived.json",
                 f"{generation}/index.json", f"{generation}/spaces.json",
                 *(f"{generation}/{part['file']}" for part in index["chunks"])]
        size = sum((folder / name).stat().st_size for name in names)
        if size > MAX_PORTABLE_BYTES - 16_384:
            raise ValueError("El paquete supera 256 MiB. Generá este paquete en el Estudio de escritorio.")

        def write(handle):
            with zipfile.ZipFile(handle, "w", compression=zipfile.ZIP_STORED) as archive:
                for name in names:
                    with (folder / name).open("rb") as source, archive.open(zipfile.ZipInfo(name), "w") as target:
                        shutil.copyfileobj(source, target, length=1024 * 1024)

        progress("archive", index["frames"])
        packages.atomic_bytes(output, write)
        source = package.data["source"]
        return {"name": package.data["name"], "file_name": f"{package.data['id']}.zip", "frames": index["frames"],
                "blocks": len(index["chunks"]), "spaces_sha256": index["spaces_sha256"],
                "space_version": index["space_version"], "points_sha256": index["points_sha256"],
                "tensor_index_sha256": packages.sha256(folder / "derived.json"),
                "native_clock_verified": source.get("native_clock_verifier") == "webcodecs_browser",
                "clock_sources": package.data["clock_sources"],
                "identity_status": source.get("identity", {}).get("status"),
                "coverage": index["coverage"]}
