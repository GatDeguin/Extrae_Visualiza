"""Join verified H553 packages to a pinned local copy of GatDeguin/repos_train."""
from dataclasses import replace
import csv
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re

import numpy as np

from . import jobs, packages

CATALOG_COMMIT = "0f28c0ed9c9950a843aba86506b3fa9c7ea7a520"
INDEX_SHA = "4c27aa9d0950aebbe1e04c1f263cc4dc591686301aff559181281fe6f7c0e606"
ANNOTATION_COLUMNS = {
    # midusi/LSA-T meta.csv and GloSL's annotations.csv at the pinned catalog revision.
    "8944ff9338828e592201e6a0649c77f3fc12d9bbd1fbc626f7570c37e2eb1287": ("label", "video"),
    "4c22709b73110c615763eeb3152cf8e6a803f3c345363f2a07f4f2f29b6f32fb": ("text", "video_ref"),
}
TASKS = {
    "lsa64": ("isolated_sign", "isolated_sign_class"),
    "lsat": ("translation", "complete_video_published_text"),
}
LSA64_ID = re.compile(r"(\d{3})_(\d{3})_(\d{3})", re.ASCII)


def class_identity(clip_id):
    match = LSA64_ID.fullmatch(clip_id)
    if not match:
        raise ValueError(f"ID de clase LSA64 inválido: {clip_id}.")
    category, signer, repetition = map(int, match.groups())
    if not (1 <= category <= 64 and 1 <= signer <= 10 and 1 <= repetition <= 5):
        raise ValueError(f"Clase, participante o repetición LSA64 fuera de rango: {clip_id}.")
    return dict(class_id=category, signer=signer, repetition=repetition)


def signer_split(signer):
    return "train" if signer <= 6 else "dev" if signer <= 8 else "test"


def read_annotations(path):
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest not in ANNOTATION_COLUMNS:
        raise ValueError("SHA-256 de las anotaciones LSA-T distinto de las fuentes fijadas.")
    text_col, recording = ANNOTATION_COLUMNS[digest]
    rows = csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""))
    return {r["id"]: (r[text_col], r[recording]) for r in rows}, digest


def read_local_partition(path, split):
    data = path.read_bytes()
    entries = json.loads(data.decode("utf-8-sig"))
    if not isinstance(entries, list) or not entries or split not in {"train", "dev"}:
        raise ValueError("Se requiere una lista local de ajuste o desarrollo formada desde Train.")
    selected = {}
    for row in entries:
        if row["split"] != split or row["repos_train_split"] != "train" or row["id"] in selected:
            raise ValueError("Partición local incompatible, ID repetido o muestra fuera de Train.")
        selected[row["id"]] = row
    return selected, hashlib.sha256(data).hexdigest()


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


def verified_cache(cache_manifest, catalog, selected, requested_ids=None):
    root = cache_manifest.resolve().parent
    data = cache_manifest.read_bytes()
    manifest_sha = hashlib.sha256(data).hexdigest()
    for line in data.decode("utf-8-sig").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if (row["dataset"], row["split"]) != (catalog.dataset, catalog.split):
            continue
        if requested_ids is not None and row["id"] not in requested_ids:
            continue
        rec = catalog.sample(row["id"])
        if row["revision"] != rec["revision"] or row.get("id") in selected:
            raise ValueError("Revisión incompatible o ID duplicado en el manifiesto.")
        for k in ("video_ref", "class_id", "signer", "repetition", "text", "video_file"):
            if k == "signer" and catalog.dataset == "lsat" and not rec.get(k) and row.get(k) in (None, ""):
                continue
            if k in rec and row.get(k) != rec[k]:
                raise ValueError(f"El campo {k} difiere del catálogo en {row['id']}.")
        video = row.get("files", {}).get("video")
        if not video:
            raise ValueError(f"El ID {row['id']} requiere RGB para extraer H553. Recuperá su video con repos_train.")
        path = (root / video["path"]).resolve()
        if (not path.is_relative_to(root) or path.stem != row["id"] or not path.is_file()
                or path.stat().st_size != video["bytes"] or packages.sha256(path) != video["sha256"]):
            raise ValueError(f"Ruta, tamaño o SHA-256 inválidos para {row['id']}.")
        selected[row["id"]] = (row, path, manifest_sha)


def linked_row(package, pair, catalog, rec, output, split, cache, annotations, annotation_sha, local, local_sha):
    clip_id = rec["id"]
    derived = package.derived(verify=True)
    if (pair.get("source_video_sha256"), pair.get("points_sha256"), pair.get("package_id")) != (
            package.data["source"].get("sha256"), package.data["points_sha256"], package.path.name):
        raise ValueError("El par de texto y puntos no corresponde al paquete.")
    if (pair.get("schema") != "lsa-studio-pair/1" or pair.get("clip_id") != clip_id
            or pair.get("split") not in {"train", "dev", "test"}
            or (pair["split"] == "test" and split != "test")
            or (catalog.dataset == "lsa64" and pair["split"] != catalog.split)
            or pair.get("tensors_index") != "derived.json"
            or "word_sign_alignment" not in pair or pair["word_sign_alignment"] is not None
            or derived["frames"] != package.data["frames"]):
        raise ValueError(f"ID, partición o contrato tensorial incompatible para {clip_id}.")
    source = cache[1] if cache else package.source
    if not source or not source.is_file() or packages.sha256(source) != pair["source_video_sha256"]:
        raise ValueError(f"El archivo RGB local difiere del paquete {clip_id}.")
    # options.subtitle is recorded at extraction. Historical imports may instead bind text
    # through an independent published CSV alongside the identity receipt.
    original = package.data.get("options", {}).get("subtitle")
    if original and any(pair.get(k) != original.get(k) for k in
                        ("text", "recording", "clip_id", "split", "provenance", "published_spans")):
        raise ValueError(f"El texto o su procedencia difieren del manifiesto de extracción de {clip_id}.")
    identity = package.data["source"].get("identity") or {}
    if catalog.dataset == "lsa64":
        details = class_identity(clip_id)
        if (any(rec[k] != value for k, value in details.items()) or not cache
                or signer_split(details["signer"]) != catalog.split or rec["text"] != pair.get("text")
                or pair.get("published_spans") or pair.get("target_unit") not in
                {"isolated_sign_class", "complete_video_published_text"}):
            raise ValueError(f"Clase, participante, repetición, RGB o etiqueta LSA64 incompatibles en {clip_id}.")
    else:
        receipt = identity.get("receipt_sha256") or package.data.get("options", {}).get("receipt_sha256")
        if (not re.fullmatch("[a-f0-9]{64}", receipt or "") or not identity.get("track")
                or identity.get("status") not in {"verified_on_native_samples", "roi_de_recibo", "historico_acreditado_por_muestra"}
                or identity["track"] != pair.get("track") or pair.get("recording") != rec["video_ref"]
                or not rec["video_ref"] or not isinstance(pair.get("text"), str) or not pair["text"].strip()
                or identity.get("recording", rec["video_ref"]) != rec["video_ref"]
                or pair.get("target_unit") != TASKS["lsat"][1]):
            raise ValueError(f"Falta evidencia de identidad, grabación o referencia LSA-T para {clip_id}.")
        if annotations is not None:
            if (annotations.get(clip_id) != (pair["text"], rec["video_ref"])
                    or (cache and cache[0]["text"] != pair["text"])):
                raise ValueError(f"El texto o la grabación difieren de las anotaciones LSA-T de {clip_id}.")
        elif not original or not str(pair.get("provenance") or "").startswith("published_subtitle"):
            raise ValueError(f"Indicá --annotations para cotejar el subtítulo publicado de {clip_id}.")
        details = dict(signer=rec.get("signer") or None, identity_receipt_sha256=receipt)
        if identity.get("sampling") == "verified_frame_index":
            details["identity_sampling"] = identity["sampling"]
            details["identity_archive_sha256"] = identity["archive_sha256"]
        if local is not None:
            entry = local.get(clip_id)
            if not entry or not entry.get("familia") or any(entry.get(k) != pair.get(field) for k, field in (
                    ("reference", "text"), ("video", "recording"), ("clip_sha256", "source_video_sha256"),
                    ("selected_signer", "track"))):
                raise ValueError(f"El paquete no corresponde a la referencia e identidad de la partición local: {clip_id}.")
            details["recording_family"] = entry["familia"]
    try:
        location = Path(os.path.relpath(package.path, output.parent)).as_posix()
    except ValueError:  # Separate Windows volumes.
        location = str(package.path.resolve())
    task, unit = TASKS[catalog.dataset]
    return {**pair, **details, "schema": "lsa-repos-train-pair/2", "package_path": location,
            "dataset": catalog.dataset, "task": task, "target_unit": unit,
            "split": split, "catalog_split": catalog.split, "package_split": pair["split"],
            "split_protocol": "local_from_catalog_train" if local is not None else "repos_train",
            "local_partition_sha256": local_sha, "annotations_sha256": annotation_sha,
            "cache_manifest_sha256": cache[2] if cache else None,
            "source_revision": rec["revision"], "package_manifest_sha256": packages.sha256(package.path / "manifest.json"),
            "package_pair_sha256": packages.sha256(package.path / "dataset.jsonl"),
            "catalog_commit": CATALOG_COMMIT, "catalog_index_sha256": INDEX_SHA,
            "catalog_match": "video_sha256_and_catalog_id" if cache else "local_receipt_and_catalog_id",
            "native_points": 553, "catalog_pose_points": 75 if catalog.dataset == "lsa64" else 543,
            "frames": package.data["frames"], "tensor_index_sha256": packages.sha256(package.path / "derived.json")}


def verified_sampling(item, receipt_path, clip_id, archives_root=None):
    receipt = jobs.receipt_for(receipt_path, item.digest)
    review = receipt.get("review") or {}
    if (packages.sha256(receipt_path) != item.identity.get("receipt_sha256")
            or receipt.get("status") != "verified" or review.get("status") != "signer_confirmed"
            or (receipt.get("id"), review.get("id")) != (clip_id, clip_id)
            or (receipt.get("selected_signer"), review.get("selected_signer")) != (item.identity.get("track"),) * 2
            or review.get("clip_sha256") != item.digest):
        raise ValueError(f"El recibo debe confirmar la identidad del señante de {clip_id}.")
    archive = jobs.file_path(receipt["archive"], archives_root or receipt_path.resolve().parent)
    if packages.sha256(archive) != receipt["archive_sha256"]:
        raise ValueError("La huella del archivo de identidad por cuadro difiere del recibo.")
    with np.load(archive, allow_pickle=False) as arrays:
        if any(str(arrays[k].item()) != value for k, value in (
                ("id", clip_id), ("source_video_sha256", item.digest), ("selected_signer", item.identity["track"]))):
            raise ValueError("La identidad del archivo por cuadro difiere de la del recibo.")
        axis, mask = arrays["frame_index"], arrays["signer_verified"]
        native_stride = int(arrays["frame_stride"].item())
        if (axis.ndim != 1 or mask.shape != axis.shape or mask.dtype != np.bool_ or axis.dtype.kind not in "iu"
                or native_stride < 1 or native_stride != receipt["frame_stride"] or not len(axis)
                or len(axis) != receipt["sampled_frames"] or int(mask.sum()) != receipt["verified_frames"]
                or np.any(axis < 0) or np.any(np.diff(axis.astype(np.int64)) <= 0) or np.any(axis % native_stride)):
            raise ValueError("Eje o máscara de identidad inválidos en el archivo de cuadros.")
        stride = math.lcm(native_stride, item.stride)
        selected = frozenset(map(int, axis[mask & (axis % stride == 0)]))
    if not selected:
        raise ValueError(f"No hay cuadros acreditados para {clip_id} con el stride solicitado.")
    identity = {**item.identity, "status": "verified_on_native_samples", "sampling": "verified_frame_index",
                "scope": "Cuadros con signer_verified en el archivo nativo, intersectados con el muestreo solicitado.",
                "archive_sha256": receipt["archive_sha256"], "native_stride": native_stride,
                "requested_stride": item.stride, "verified_selected_frames": len(selected)}
    return replace(item, identity=identity, stride=stride, verified_frames=selected)


def published_target(item, row, annotations, review, local):
    clip = row["id"]
    text, recording = annotations.get(clip, (None, None))
    if (not item.roi or not text or not recording or (row["text"], row["video_ref"]) != (text, recording)
            or any(review.get(k) is not None and review[k] != expected for k, expected in (
                ("reference", text), ("source_recording", recording), ("recording", recording)))):
        raise ValueError(f"La referencia o la grabación difiere de las anotaciones publicadas de {clip}.")
    spans = review.get("published_spans")
    span_source = "identity_receipt" if spans is not None else None
    if local is not None:
        entry = local.get(clip)
        if (not entry or any(entry.get(k) != expected for k, expected in (
                ("reference", text), ("video", recording), ("clip_sha256", item.digest),
                ("selected_signer", item.identity["track"])))
                or (spans is not None and entry.get("published_spans") is not None and spans != entry["published_spans"])):
            raise ValueError(f"La referencia, identidad o intervalos difieren de la partición local de {clip}.")
        if spans is None and entry.get("published_spans") is not None:
            spans, span_source = entry["published_spans"], "local_partition"
    return replace(item, identity={**item.identity, "recording": recording}, subtitle={
        "clip_id": clip, "text": text, "recording": recording, "split": row["split"],
        "provenance": "published_subtitle_verified_csv", "published_spans": spans, "published_spans_source": span_source})


def extract_cached(cache, catalog, args, root, model, annotations, local=None):
    candidates = []
    for sample_id, (row, video, _) in cache.items():
        entry = {"path": str(video), "sha256": row["files"]["video"]["sha256"], "stride": args.stride}
        if catalog.dataset == "lsat":
            if not args.track_receipts or annotations is None:
                raise ValueError("Para extraer ejemplos LSA-T indicá --track-receipts y --annotations.")
            entry["track_receipt"] = args.track_receipts / (sample_id + ".json")
            item = jobs.video_input(entry)
            item = verified_sampling(item, entry["track_receipt"], sample_id, args.track_archives_root)
            review = jobs.receipt_for(entry["track_receipt"], item.digest)["review"]
            item = published_target(item, row, annotations, review, local)
        else:
            reference = {"text": row["text"], "clip_id": sample_id, "recording": None, "split": catalog.split,
                         "provenance": "repos_train_class_label", "published_spans": None, "dataset": "lsa64",
                         "task": "isolated_sign", "target_unit": TASKS["lsa64"][1], **class_identity(sample_id)}
            item = replace(jobs.video_input(entry), subtitle=reference)
        path, _ = jobs.extract_video(item, root, model)
        jobs.convert_package(path)
        candidates.append((path, packages.read_json(path / "dataset.jsonl")))
    return candidates


def integrate(args, root, model):
    local, local_sha = None, None
    annotations, annotation_sha = None, None
    manifests = args.cache_manifest or []
    if not args.packages and not manifests:
        raise ValueError("Indicá --packages, --cache-manifest o ambos.")
    if args.dataset == "lsa64" and (args.local_partition or args.annotations or args.track_receipts or args.track_archives_root):
        raise ValueError("La partición local, las anotaciones y los recibos por pista corresponden a LSA-T.")
    if args.local_partition:
        local, local_sha = read_local_partition(args.local_partition, args.split)
    if args.annotations:
        annotations, annotation_sha = read_annotations(args.annotations)
    catalog = Catalog(args.catalog, args.dataset, "train" if local is not None else args.split)
    output = args.index.resolve()
    if output.suffix.lower() != ".jsonl" or output.is_relative_to(catalog.base):
        raise ValueError("Elegí un índice .jsonl fuera del catálogo original.")
    if output in {m.resolve() for m in manifests}:
        raise ValueError("El índice de salida coincide con el manifiesto de entrada.")
    candidates = [(p.resolve(), packages.read_json(p / "dataset.jsonl")) for p in args.packages or []]
    requested = {pair["clip_id"] for _, pair in candidates} if candidates else None
    if requested is None and local is not None:
        requested = set(local)
    cache = {}
    for manifest in manifests:
        verified_cache(manifest, catalog, cache, requested)
    if manifests and not cache:
        raise ValueError("Los manifiestos no contienen videos de la selección y partición solicitadas.")
    if args.packages and manifests and requested != set(cache):
        raise ValueError("Falta un video de los paquetes seleccionados en los manifiestos RGB.")
    if not candidates:
        candidates = extract_cached(cache, catalog, args, root, model, annotations, local)
    rows = []
    for path, pair in candidates:
        if output.is_relative_to(path):
            raise ValueError("El índice de salida debe quedar fuera de los paquetes verificados.")
        pkg = packages.Package(path, verify=True)
        rec = catalog.sample(pair["clip_id"])
        rows.append(linked_row(pkg, pair, catalog, rec, output, args.split, cache.get(rec["id"]),
                               annotations, annotation_sha, local, local_sha))
    if len({row["clip_id"] for row in rows}) != len(rows):
        raise ValueError("La selección repite un clip.")
    output.parent.mkdir(parents=True, exist_ok=True)
    packages.atomic_bytes(output, lambda file: file.write(b"".join(packages.canonical(row) + b"\n" for row in rows)))
    return {"index": str(output), "sha256": packages.sha256(output), "dataset": args.dataset,
            "task": TASKS[args.dataset][0], "split": args.split, "catalog_split": catalog.split, "samples": len(rows),
            "frames": sum(r["frames"] for r in rows), "catalog_commit": CATALOG_COMMIT}
