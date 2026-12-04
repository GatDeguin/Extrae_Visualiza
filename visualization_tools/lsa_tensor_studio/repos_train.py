"""Join verified H553 packages to a pinned local copy of GatDeguin/repos_train."""
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path

from . import jobs, packages

CATALOG_COMMIT = "0f28c0ed9c9950a843aba86506b3fa9c7ea7a520"
INDEX_SHA = "4c27aa9d0950aebbe1e04c1f263cc4dc591686301aff559181281fe6f7c0e606"


class Catalog:
    def __init__(self, base, dataset, split):
        self.base = Path(base).resolve()
        data = self.base.joinpath("shard-index.json").read_bytes()
        if hashlib.sha256(data).hexdigest() != INDEX_SHA:
            raise ValueError("El índice difiere de la revisión fijada de repos_train.")
        self.dataset, self.split = dataset, split
        self.shards = [e for e in json.loads(data)["datasets"][dataset] if e["split"] == split]
        self.loaded = {}

    def sample(self, sample_id):
        for e in self.shards:
            if e["first_id"] <= sample_id <= e["last_id"]:
                if e["path"] not in self.loaded:
                    data = self.base.joinpath(e["path"]).read_bytes()
                    if hashlib.sha256(data).hexdigest() != e["sha256"]:
                        raise ValueError("La huella del bloque de catálogo difiere.")
                    block = json.loads(data)
                    if (block["dataset"], block["split"]) != (self.dataset, self.split):
                        raise ValueError("Partición inesperada.")
                    self.loaded[e["path"]] = {r["id"]: {**r, "revision": block["revision"]} for r in block["rows"]}
                if sample_id in self.loaded[e["path"]]:
                    return self.loaded[e["path"]][sample_id]
        raise ValueError(f"El ID {sample_id} no figura en {self.dataset}/{self.split}.")


def verified_cache(cache_manifest, catalog):
    root = cache_manifest.resolve().parent
    selected = {}
    for line in cache_manifest.read_text(encoding="utf-8-sig").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if (row["dataset"], row["split"]) != (catalog.dataset, catalog.split):
            continue
        rec = catalog.sample(row["id"])
        if row["revision"] != rec["revision"] or row.get("id") in selected:
            raise ValueError("Revisión incompatible o ID duplicado en el manifiesto.")
        for k in ("video_ref", "class_id", "signer", "text", "video_file"):
            if k in rec and row.get(k) != rec[k]:
                raise ValueError(f"El campo {k} difiere del catálogo en {row['id']}.")
        video = row.get("files", {}).get("video")
        if not video:
            raise ValueError(f"El ID {row['id']} requiere RGB para extraer H553. Recuperá su video con repos_train.")
        path = (root / video["path"]).resolve()
        if not path.is_relative_to(root) or not path.is_file() or path.stat().st_size != video["bytes"] or packages.sha256(path) != video["sha256"]:
            raise ValueError(f"Ruta, tamaño o SHA-256 inválidos para {row['id']}.")
        selected[row["id"]] = row, path
    if not selected:
        raise ValueError("El manifiesto no contiene videos de la partición solicitada.")
    return selected


def linked_row(package, pair, catalog, rec, basis, output):
    package.derived(verify=True)
    if (pair.get("source_video_sha256"), pair.get("points_sha256"), pair.get("package_id")) != (
            package.data["source"].get("sha256"), package.data["points_sha256"], package.path.name):
        raise ValueError("El par de texto y puntos no corresponde al paquete.")
    if pair.get("split") != catalog.split or pair.get("clip_id") != rec["id"]:
        raise ValueError("El ID o la partición difieren del par de entrenamiento.")
    if not package.source or packages.sha256(package.source) != pair["source_video_sha256"]:
        raise ValueError("El archivo RGB local difiere del paquete.")
    if rec.get("text") and pair.get("text") != rec["text"]:
        raise ValueError("El texto de clase difiere del catálogo.")
    try:
        location = Path(os.path.relpath(package.path, output.parent)).as_posix()
    except ValueError:  # Separate Windows volumes.
        location = str(package.path.resolve())
    return {**pair, "schema": "lsa-repos-train-pair/1", "package_path": location, "dataset": catalog.dataset,
            "split": catalog.split, "signer": rec.get("signer"), "source_revision": rec["revision"],
            "catalog_commit": CATALOG_COMMIT, "catalog_index_sha256": INDEX_SHA, "catalog_match": basis,
            "native_points": 553, "catalog_pose_points": 75 if catalog.dataset == "lsa64" else 543,
            "frames": package.data["frames"], "tensor_index_sha256": packages.sha256(package.path / "derived.json")}


def integrate(args, root, model):
    catalog = Catalog(args.catalog, args.dataset, args.split)
    output = args.index.resolve()
    if output.suffix.lower() != ".jsonl" or output.is_relative_to(catalog.base):
        raise ValueError("Elegí un índice .jsonl fuera del catálogo original.")
    if args.cache_manifest and output == args.cache_manifest.resolve():
        raise ValueError("El índice de salida coincide con el manifiesto de entrada.")
    candidates = []
    if args.cache_manifest:
        for sample_id, (row, video) in verified_cache(args.cache_manifest, catalog).items():
            item = jobs.video_input({"path": str(video), "sha256": row["files"]["video"]["sha256"],
                                     "stride": args.stride})
            subtitle = {"text": row["text"], "clip_id": sample_id, "recording": row.get("video_ref"),
                        "split": args.split, "provenance": "repos_train_video_manifest", "published_spans": None}
            path, _ = jobs.extract_video(replace(item, subtitle=subtitle), root, model)
            jobs.convert_package(path)
            candidates.append((path, "video_sha256_and_catalog_id"))
    else:
        candidates = [(p.resolve(), "local_receipt_and_catalog_id") for p in args.packages]
    rows = []
    for path, basis in candidates:
        if output.is_relative_to(path):
            raise ValueError("El índice de salida debe quedar fuera de los paquetes verificados.")
        pkg = packages.Package(path, verify=True)
        pair = packages.read_json(path / "dataset.jsonl")
        if not args.cache_manifest and not pkg.data["source"].get("identity", {}).get("receipt_sha256"):
            raise ValueError("El paquete necesita un recibo de identidad o el manifiesto de videos del Hub.")
        rows.append(linked_row(pkg, pair, catalog, catalog.sample(pair["clip_id"]), basis, output))
    if len({row["clip_id"] for row in rows}) != len(rows):
        raise ValueError("La selección repite un clip.")
    output.parent.mkdir(parents=True, exist_ok=True)
    packages.atomic_bytes(output, lambda file: file.write(b"".join(packages.canonical(row) + b"\n" for row in rows)))
    return {"index": str(output), "dataset": args.dataset, "split": args.split, "samples": len(rows),
            "frames": sum(r["frames"] for r in rows), "catalog_commit": CATALOG_COMMIT}
