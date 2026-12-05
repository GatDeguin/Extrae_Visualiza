import json
from pathlib import Path

import numpy as np
import pytest

from visualization_tools.lsa_tensor_studio import jobs, packages, subtitles, web_sequence


def test_editorial_parts_require_agreement_of_text_and_verified_times():
    raw = "[('Primera parte.', 34.0, 34.9), ('La segunda.', 35.1, 36.1)]"
    windows = [(50_000, 950_000), (1_150_000, 2_150_000)]
    assert subtitles.match_editorial_cues(raw, "Primera parte. La segunda.", windows) == ["Primera parte.", "La segunda."]
    assert subtitles.match_editorial_cues(raw, "Texto distinto.", windows) is None
    assert subtitles.match_editorial_cues(raw, "Primera parte. La segunda.", [windows[0], (1_400_000, 2_400_000)]) is None


def test_reference_file_yields_one_training_text_and_separate_playback_cues(tmp_path):
    package = make_package(tmp_path)
    path = tmp_path / "referencia.vtt"
    path.write_text("WEBVTT\n\n00:01.000 --> 00:02.100\nUn ejemplo.\n\n00:03.000 --> 00:04.000\nOtro.", encoding="utf-8")
    entry = dict(path=package.source.name, reference_subtitles=path.name, recording="turno", split="train")
    item = jobs.video_input(entry, tmp_path)
    assert item.subtitle["text"] == "Un ejemplo. Otro."
    assert item.subtitle["reference_subtitles_sha256"] == packages.sha256(path)
    package.data["source"].update(identity={}, sha256=item.digest)
    package.data["options"]["subtitle"] = item.subtitle
    jobs.write_dataset(package.path, package.data, item.subtitle)
    packages.write_json(package.path / "reference-cues.json", item.reference_track)
    row = package.dataset_row()
    assert row["word_sign_alignment"] is None and row["published_spans"] is None and row["split"] == "train"
    sequence = web_sequence.export_sequence(package, {"text": row["text"]})
    assert sequence["schema"] == "lsa-studio-sequence/1" and sequence["dataset"] is None
    assert [cue["text"] for cue in sequence["cues"]] == ["Un ejemplo.", "Otro."]
    assert sequence["frames"][-1]["timestamp_us"] < sequence["cues"][0]["start_us"]
    with pytest.raises(ValueError, match="difiere"):
        jobs.video_input({**entry, "subtitle": "Otro texto"}, tmp_path)
    packages.write_json(package.path / "reference-cues.json", {**item.reference_track, "cues": []})
    with pytest.raises(ValueError, match="difiere"):
        subtitles.get_subtitles(package)


def test_webvtt_supports_metadata_and_renders_entities_as_plain_text():
    text = (
        "\ufeffWEBVTT Local\r\n\r\nNOTE comentario\r\nignorado\r\n\r\n"
        "STYLE\r\n::cue { color: red }\r\n\r\n"
        "12\r\n00:00.500 --> 00:02.100 align:start position:25%\r\n"
        "<v Ana><i>Hola &amp; adiós</i><br>&lt;b&gt; <00:00:01.000>sí\r\n"
        "Otra línea.\r\n\r\n"
        "00:00.500 --> 00:01.000\r\nEmpate.\r\n"
    )
    assert subtitles.parse_cues(text, "vtt", offset_ms=-600) == [
        {"start_us": -100000, "end_us": 1500000, "text": "Hola & adiós\n<b> sí\nOtra línea."},
        {"start_us": -100000, "end_us": 400000, "text": "Empate."},
    ]


@pytest.mark.parametrize("clock", [
    "00:00:01,000 --> 00:61:04,000",
    "00:00:01,000 --> 00:00:01,000",
    "00:00:01,00 --> 00:00:01,200",
    "00:00:01,000 -> 00:00:02,000",
    "00:00:01,000 --> 00:00:02,000 --> 00:00:03,000",
])
def test_srt_rejects_malformed_clock(clock):
    with pytest.raises(ValueError, match="bloque"):
        subtitles.parse_cues(f"1\n{clock}\nTexto.\n", ".srt")


def test_malformed_markup_is_reported_without_leaking_parser_assertion():
    with pytest.raises(ValueError, match="bloque 1"):
        subtitles.parse_cues("00:00.500 --> 00:02.100\n<![malformado]> Texto\n", "vtt")


def make_package(tmp_path: Path) -> packages.Package:
    source = tmp_path / "video.mp4"
    source.touch()
    writer = packages.PointWriter(tmp_path, "clip-01", "Clip", {"path": str(source)}, {})
    for index, stamp in [(0, 0), (2, 133001), (4, 265002), (6, 450000), (8, 535010), (10, 889910)]:
        writer.append({
            "native_xyz": np.zeros((553, 3), dtype=np.float32),
            "native_valid": np.zeros((553, 3), dtype=bool),
            "point_usable": np.zeros(553, dtype=bool),
            "image_size": np.array([640, 480], dtype=np.int32),
            "frame_index": np.int64(index),
            "timestamp_us": np.int64(stamp),
            "segment_id": np.int32(0),
            "time_valid": np.bool_(True),
        })
    return packages.Package(writer.publish())


def write_dataset(package: packages.Package, spans) -> Path:
    path = package.path / "dataset.jsonl"
    row = {
        "schema": "lsa-studio-pair/1",
        "package_id": package.data["id"],
        "points_sha256": package.data["points_sha256"],
        "provenance": "published_subtitle_technical_review_only",
        "text": "el agua tiene un valor muy grande.",
        "published_spans": spans,
    }
    path.write_text(json.dumps(row, ensure_ascii=False) + "\n", encoding="utf-8")
    return path


def test_published_cues_use_physical_indices_and_irregular_clock(tmp_path):
    package = make_package(tmp_path)
    write_dataset(package, [[2, 6], [7, 12], [30, 42]])
    track = subtitles.get_subtitles(package)
    assert track["source"] == "published"
    assert track["timing"] == "published_spans"
    assert track["cues"] == [
        {"start_us": 133001, "end_us": 450000, "text": "el agua tiene un valor muy grande."},
        {"start_us": 535010, "end_us": 889911, "text": "el agua tiene un valor muy grande."},
    ]


def test_full_turn_is_explicit_and_attachment_preserves_dataset(tmp_path):
    package = make_package(tmp_path)
    dataset = write_dataset(package, None)
    original = dataset.read_bytes()
    track = subtitles.get_subtitles(package)
    assert track["timing"] == "whole_turn"
    assert track["cues"][0]["end_us"] == 889911
    attached = subtitles.attach_subtitles(
        package, "1\n00:00:00,010 --> 00:00:01,200\n¡Hola!\n", "srt", 40, "traducción.srt"
    )
    assert attached == subtitles.get_subtitles(package)
    assert attached["source"] == "attached"
    assert attached["cues"] == [{"start_us": 50000, "end_us": 1240000, "text": "¡Hola!"}]
    assert dataset.read_bytes() == original
    assert subtitles.published_cues(package)[0]["text"] == "el agua tiene un valor muy grande."
    with pytest.raises(ValueError):
        subtitles.attach_subtitles(package, "reloj incorrecto", "srt")
    assert subtitles.get_subtitles(package) == attached


def test_related_sidecar_is_used_only_when_no_package_track_exists(tmp_path):
    package = make_package(tmp_path)
    assert subtitles.get_subtitles(package)["cues"] == []
    package.source.with_suffix(".vtt").write_text(
        "WEBVTT\n\n00:00.500 --> 00:02.100\n<i>Texto del archivo</i>\n", encoding="utf-8-sig",
    )
    assert subtitles.get_subtitles(package)["source"] == "sidecar"
    assert subtitles.get_subtitles(package)["cues"][0]["text"] == "Texto del archivo"
    write_dataset(package, [[2, 4]])
    assert subtitles.get_subtitles(package)["source"] == "published"
