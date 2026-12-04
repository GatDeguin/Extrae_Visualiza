"""Build the two offline-readable Pages catalogs from the pinned repos_train shards."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path

from .packages import atomic_bytes
from .repos_train import CATALOG_COMMIT, INDEX_SHA, read_annotations


def digest(path):
    with path.open("rb") as stream:
        h = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            h.update(chunk)
        return h.hexdigest()


def media_from_cache(paths):
    media = {}
    for manifest in paths:
        root = manifest.resolve().parent
        for line in manifest.read_text(encoding="utf-8-sig").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            video = row.get("files", {}).get("video")
            if video is None:
                continue
            path = (root / video["path"]).resolve()
            if not path.is_relative_to(root) or path.stat().st_size != video["bytes"] or digest(path) != video["sha256"]:
                raise ValueError(f"El video de caché difiere del manifiesto: {row['id']}")
            key = (row["dataset"], row["id"])
            value = (row["revision"], row["split"], path.stat().st_size, video["sha256"])
            if key in media and media[key] != value:
                raise ValueError(f"Videos de caché incompatibles: {key}")
            media[key] = value
    return media


def catalog_rows(base, dataset, shards, cache, clips):
    seen = set()
    rows = []
    revisions = set()
    for shard in shards:
        raw = (base / shard["path"]).read_bytes()
        if hashlib.sha256(raw).hexdigest() != shard["sha256"]:
            raise ValueError(f"Bloque modificado: {shard['path']}")
        block = json.loads(raw)
        if (block["dataset"], block["split"]) != (dataset, shard["split"]):
            raise ValueError("Partición incompatible.")
        revisions.add(block["revision"])
        for sample in block["rows"]:
            key = sample["id"]
            if key in seen or Path(key).name != key or sample["split"] != block["split"]:
                raise ValueError(f"ID incompatible: {key}")
            seen.add(key)
            row = {k: sample[k] for k in ("id","split","text","signer","class_id","repetition","video_ref",
                   "start","end","video_file","pose_url","pose_git_sha1") if sample.get(k) not in (None,"")}
            row["catalog_frames"] = int(sample["n_frames"])
            if dataset == "lsat":
                prefix = "https://huggingface.co/datasets/pedroodb/glosl-lsat/resolve/" + block["revision"] + "/"
                row.update(video_url=prefix+sample["video_file"], pose_url=prefix+sample["pose_file"])
            cached = cache.get((dataset,key))
            if cached:
                if cached[:2] != (block["revision"],block["split"]):
                    raise ValueError(f"Revisión incompatible: {key}")
                row.update(source_video_bytes=cached[2],source_video_sha256=cached[3])
            rows.append(row)
    if len(revisions) != 1:
        raise ValueError("El catálogo contiene más de una revisión.")
    if clips and dataset == "lsat":
        videos = {p.stem:p for p in clips.glob("*.mp4")}
        if set(videos) != seen:
            raise ValueError("La colección oficial y el catálogo no contienen los mismos IDs.")
        with ThreadPoolExecutor(max_workers=4) as executor:
            for row, sha in zip(rows, executor.map(digest, (videos[r["id"]] for r in rows))):
                path = videos[row["id"]]
                row.update(source_video_sha256=sha,source_video_bytes=path.stat().st_size)
    return revisions.pop(),rows


def official_manifest(catalog, clips, annotations, output):
    """Bind the RGB edition already hashed by build() to the official local subtitles."""
    references, annotation_sha = read_annotations(annotations)
    if output.suffix != ".jsonl" or not clips.resolve().is_relative_to(output.parent.resolve()):
        raise ValueError("Guardá el manifiesto .jsonl en el directorio del corpus o en su carpeta de videos.")
    if catalog["dataset"] != "lsat" or catalog["catalog_index_sha256"] != INDEX_SHA:
        raise ValueError("Se requiere el catálogo fijado de LSA-T.")
    if set(references) != {r["id"] for r in catalog["rows"]}:
        raise ValueError("Las referencias editoriales y el catálogo difieren.")
    def lines():
        for row in catalog["rows"]:
            video = (clips / (row["id"] + ".mp4")).resolve()
            text, recording = references[row["id"]]
            if row["video_ref"] != recording or video.stat().st_size != row["source_video_bytes"]:
                raise ValueError(f"Video o grabación incompatible: {row['id']}")
            rel = video.relative_to(output.parent.resolve()).as_posix()
            item = {k:row[k] for k in ("id","split","video_ref","video_file")}
            item.update(dataset="lsat",revision=catalog["revision"],text=text,
                        source_variant="midusi/LSA-T",annotations_sha256=annotation_sha,
                        files={"video":{"path":rel,"bytes":row["source_video_bytes"],"sha256":row["source_video_sha256"]}})
            yield (json.dumps(item,ensure_ascii=False,separators=(",",":"))+"\n").encode()
    atomic_bytes(output,lambda stream:stream.writelines(lines()))
    return {"path":str(output),"rows":len(references),"sha256":digest(output),"annotations_sha256":annotation_sha}


def build(catalog, destination, clips=None, manifests=()):
    raw = (catalog/"shard-index.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != INDEX_SHA:
        raise ValueError("El índice de repos_train no coincide con la revisión fijada.")
    destination.mkdir(parents=True,exist_ok=True)
    cache = media_from_cache(manifests)
    summary = {}
    for dataset,shards in json.loads(raw)["datasets"].items():
        revision,rows = catalog_rows(catalog,dataset,shards,cache,clips)
        document = dict(schema="lsa-pages-catalog/1", dataset=dataset, revision=revision,
                        catalog_commit=CATALOG_COMMIT,catalog_index_sha256=INDEX_SHA,rows=rows)
        encoded = (json.dumps(document,ensure_ascii=False,separators=(",",":"))+"\n").encode()
        atomic_bytes(destination/(dataset+".json"), lambda stream: stream.write(encoded))
        summary[dataset] = {"catalogados":len(rows),"particiones":dict(Counter(r["split"] for r in rows)),
                            "rgb_con_huella":sum("source_video_sha256" in r for r in rows),
                            "sha256_catalogo":hashlib.sha256(encoded).hexdigest()}
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", required=True, type=Path)
    parser.add_argument("--destination", required=True, type=Path)
    parser.add_argument("--official-clips", type=Path)
    parser.add_argument("--cache-manifest", type=Path, nargs="+", default=[])
    parser.add_argument("--official-manifest", type=Path, help="JSONL privado para usar los videos locales en repos-train.")
    parser.add_argument("--annotations", type=Path, help="meta.csv oficial para --official-manifest.")
    args = parser.parse_args()
    if args.official_manifest and not (args.official_clips and args.annotations):
        parser.error("--official-manifest requiere --official-clips y --annotations")
    result = build(args.catalog,args.destination,args.official_clips,args.cache_manifest)
    if args.official_manifest:
        catalog = json.loads((args.destination/"lsat.json").read_text(encoding="utf-8"))
        result["local_manifest"] = official_manifest(catalog,args.official_clips,args.annotations,args.official_manifest)
    print(json.dumps(result,ensure_ascii=False))
