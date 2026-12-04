from types import SimpleNamespace

import numpy as np
import pytest

from visualization_tools.lsa_tensor_studio import jobs, packages, repos_train
from visualization_tools.lsa_tensor_studio.__main__ import parser


def test_check_cached_rgb_and_pinned_class(tmp_path):
    clip_id = "002_007_001"
    rgb = tmp_path / (clip_id + ".mp4")
    rgb.write_bytes(b"RGB fixture")
    catalog_row = dict(id=clip_id, split="dev", revision="rev", text="etiqueta", **repos_train.class_identity(clip_id))
    catalog = SimpleNamespace(dataset="lsa64", split="dev", sample=lambda _: catalog_row)
    entry = {**catalog_row, "dataset": "lsa64", "files": {"video": {
        "path": rgb.name, "bytes": rgb.stat().st_size, "sha256": packages.sha256(rgb)}}}
    manifest = tmp_path / "manifest.jsonl"
    packages.write_json(manifest, entry)
    result = {}
    repos_train.verified_cache(manifest, catalog, result)
    assert result[clip_id] == (entry, rgb, packages.sha256(manifest))
    with pytest.raises(ValueError, match="duplicado"):
        repos_train.verified_cache(manifest, catalog, result)
    packages.write_json(manifest, {**entry, "repetition": 5})
    with pytest.raises(ValueError, match="repetition"):
        repos_train.verified_cache(manifest, catalog, {})
    packages.write_json(manifest, entry)
    rgb.write_bytes(b"BAD fixture")
    with pytest.raises(ValueError, match="SHA-256"):
        repos_train.verified_cache(manifest, catalog, {})


def make_package(folder, clip, text, identity, recording, split):
    folder.mkdir()
    rgb = folder / (clip + ".mp4")
    rgb.write_bytes(clip.encode())
    points = folder / "points.npz"
    points.write_bytes(b"points")
    chunk = dict(start=0, end=1, file=points.name, sha256=packages.sha256(points))
    subtitle = dict(clip_id=clip, text=text, split=split, recording=recording, published_spans=None,
                    provenance="published_subtitle_technical_review_only" if recording else "repos_train_video_manifest")
    data = dict(id=folder.name, schema=packages.SCHEMA, source=dict(identity=identity, sha256=packages.sha256(rgb),
                path=str(rgb)), frames=1, chunks=[chunk], points_sha256=packages.identity([chunk]), options=dict(subtitle=subtitle))
    packages.write_json(folder / "manifest.json", data)
    jobs.write_dataset(folder, data, subtitle)
    derived = folder / "tensors"
    derived.mkdir()
    packages.write_json(derived / "spaces.json", {})
    (derived / points.name).write_bytes(points.read_bytes())
    packages.write_json(folder / "derived.json", dict(chunks=[chunk], points_sha256=data["points_sha256"], frames=1,
                        directory=derived.name, spaces_sha256=packages.sha256(derived / "spaces.json"), schema="lsa-studio-tensors/1"))
    return packages.Package(folder), packages.read_json(folder / "dataset.jsonl")


def read_training(out, split):
    pytest.importorskip("torch")
    pytest.importorskip("sentencepiece")
    from visualization_tools.lsa_tensor_studio import train_h553
    return train_h553.read_indexes([out], split)


def test_local_partition_roundtrip_and_independent_text(tmp_path):
    clip, recording, text = "episodio_1", "episodio", "la referencia publicada"
    track = "signer_0"
    identity = {"track": track, "receipt_sha256": "a" * 64, "status": "verified_on_native_samples"}
    pkg, pair = make_package(tmp_path / "paquete", clip, text, identity, recording, "train")
    catalog = SimpleNamespace(split="train", dataset="lsat")
    rec = dict(id=clip, video_ref=recording, revision="rev", signer="")
    entry = dict(reference=text, selected_signer=track, video=recording, familia=recording, clip_sha256=pair["source_video_sha256"])
    out = tmp_path / "dev.jsonl"

    def link(annotations):
        return repos_train.linked_row(pkg, pair, catalog, rec, out, "dev", None, annotations,
                                      "b" * 64, {clip: entry}, "c" * 64)
    with pytest.raises(ValueError, match="anotaciones"):
        link({clip: ("texto ajeno", recording)})
    row = link({clip: (text, recording)})
    assert (row["catalog_split"], row["package_split"], row["split"]) == ("train", "train", "dev")
    assert row["word_sign_alignment"] is None
    packages.write_json(out, row)
    assert read_training(out, "dev")[0]["pair"]["task"] == "translation"
    packages.write_json(out, {**row, "catalog_split": "test"})
    with pytest.raises(ValueError, match="partición local"):
        read_training(out, "dev")
    pkg.data["source"]["identity"] = {}
    with pytest.raises(ValueError, match="identidad"):
        link({clip: (text, recording)})


def test_legacy_class_row_and_protocol_controls(tmp_path):
    clip = "002_007_001"
    pkg, pair = make_package(tmp_path / "paquete", clip, "etiqueta", {}, None, "dev")
    row = {**pair, "schema": "lsa-repos-train-pair/1", "dataset": "lsa64", "package_path": pkg.path.name,
           "signer": 7, "catalog_commit": repos_train.CATALOG_COMMIT, "catalog_index_sha256": repos_train.INDEX_SHA,
           "tensor_index_sha256": packages.sha256(pkg.path / "derived.json")}
    out = tmp_path / "viejo.jsonl"
    packages.write_json(out, row)
    loaded = read_training(out, "dev")[0]["pair"]
    assert (loaded["task"], loaded["class_id"], loaded["signer"], loaded["repetition"]) == ("isolated_sign", 2, 7, 1)
    assert loaded["target_unit"] == "isolated_sign_class"
    packages.write_json(out, {**row, "signer": 8})
    with pytest.raises(ValueError, match="participante"):
        read_training(out, "dev")


def test_reject_mixed_tasks_and_overlapping_participants():
    pytest.importorskip("torch")
    pytest.importorskip("sentencepiece")
    from visualization_tools.lsa_tensor_studio import train_h553
    def sample(dataset, task, clip, signer=None):
        return dict(pair=dict(dataset=dataset, task=task, clip_id=clip, signer=signer), index=dict(spaces_sha256="space"))
    sign = sample("lsa64", "isolated_sign", "a", 1)
    with pytest.raises(ValueError, match="corridas separadas"):
        train_h553.check_splits([sign], [sample("lsat", "translation", "b")])
    with pytest.raises(ValueError, match="participante"):
        train_h553.check_splits([sign], [sample("lsa64", "isolated_sign", "b", 1)])


def test_unattributed_lsat_cache_and_unpinned_annotations_rejected(tmp_path):
    bad = tmp_path / "annotations.csv"
    bad.write_text("id,text,video_ref\nany,inventado,episodio", encoding="utf8")
    with pytest.raises(ValueError, match="SHA-256"):
        repos_train.read_annotations(bad)
    args = parser().parse_args(["repos-train", "--catalog", ".", "--split", "train", "--dataset", "lsat",
                                "--cache-manifest", "manifest.jsonl", "--index", "salida.jsonl"])
    cache = {"id": ({"files": {"video": {"sha256": "a" * 64}}}, bad, "b" * 64)}
    with pytest.raises(ValueError, match="track-receipts"):
        repos_train.extract_cached(cache, SimpleNamespace(dataset="lsat"), args, tmp_path, None, None)


def test_verified_sampling_uses_only_confirmed_indices(tmp_path):
    rgb = tmp_path / "clip.mp4"
    rgb.write_bytes(b"rgb")
    digest = packages.sha256(rgb)
    archive = tmp_path / "nativo.npz"
    np.savez(archive, id="clip", selected_signer="signer_0", source_video_sha256=digest, frame_stride=2,
             frame_index=np.array([0, 2, 4, 6, 8]), signer_verified=np.array([True, True, False, True, True]))
    directory = tmp_path / "recibos"
    directory.mkdir()
    receipt = directory / "clip.json"
    data = dict(id="clip", status="verified", source_video_sha256=digest, selected_signer="signer_0",
                roi_pixels=[0, 0, 32, 32], archive=archive.name, archive_sha256=packages.sha256(archive),
                sampled_frames=5, verified_frames=4, frame_stride=2,
                review=dict(id="clip", status="signer_confirmed", clip_sha256=digest, selected_signer="signer_0"))
    def load():
        item = jobs.video_input({"path": rgb, "track_receipt": receipt, "stride": 4})
        return repos_train.verified_sampling(item, receipt, "clip", tmp_path)
    packages.write_json(receipt, data)
    item = load()
    assert item.verified_frames == {0, 8} and item.stride == 4
    assert item.identity["sampling"] == "verified_frame_index" and item.identity["verified_selected_frames"] == 2
    packages.write_json(receipt, {**data, "status": "pending"})
    with pytest.raises(ValueError, match="confirmar la identidad"):
        load()
    packages.write_json(receipt, {**data, "archive_sha256": "0" * 64})
    with pytest.raises(ValueError, match="huella"):
        load()


def test_separate_published_text_and_identity_sources(tmp_path):
    row = dict(id="clip", video_ref="emisión", text="oración publicada", split="train")
    item = jobs.VideoInput(tmp_path / "clip.mp4", "clip", "a" * 64, (0, 0, 32, 32), {"track": "signer_0"}, None, 2)
    annotation = {"clip": (row["text"], row["video_ref"])}
    entry = dict(reference=row["text"], video=row["video_ref"], clip_sha256=item.digest,
                 selected_signer="signer_0", published_spans=[[2, 9]])
    target = repos_train.published_target(item, row, annotation, {}, {"clip": entry})
    assert target.subtitle["text"] == row["text"] and target.identity["recording"] == row["video_ref"]
    assert target.subtitle["published_spans"] == [[2, 9]] and target.subtitle["published_spans_source"] == "local_partition"
    assert repos_train.published_target(item, row, annotation, {}, None).subtitle["published_spans"] is None
    with pytest.raises(ValueError, match="anotaciones"):
        repos_train.published_target(item, row, annotation, {"recording": "otra emisión"}, None)
    with pytest.raises(ValueError, match="intervalos"):
        repos_train.published_target(item, row, annotation, {"published_spans": [[3, 20]]}, {"clip": entry})
