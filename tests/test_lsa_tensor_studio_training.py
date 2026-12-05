import numpy as np
import pytest

pytest.importorskip("torch")
pytest.importorskip("sentencepiece")
from visualization_tools.lsa_tensor_studio import train_h553 as trainer


def block(path, times):
    size = len(times)
    arrays = dict(timestamp_us=np.array(times), good_transition=np.ones(size, dtype=bool),
                  delta_seconds=np.full(size, .04))
    for name, mask in trainer.FIELDS:
        shape = (size, 553, 2) if name == "point_image_xy" else (size, 1)
        arrays[name] = np.ones(shape, dtype="float32")
        arrays[mask] = np.ones(shape, dtype=bool)
    arrays["point_image_xy"][:, 0, 0] = 7
    arrays["point_image_valid"][:, 0, 0] = False
    np.savez(path, **arrays)


def sequence(folder):
    block(folder / "first.npz", [0, 40000])
    block(folder / "second.npz", [80000])
    return dict(folder=folder, pair={"text": "un ejemplo", "package_id": "A"},
                index={"frames": 3, "chunks": [
                    {"start": 0, "end": 2, "file": "first.npz"}, {"start": 2, "end": 3, "file": "second.npz"}]})


def test_features_keep_masks_and_join_chunks(tmp_path):
    sample = sequence(tmp_path)
    features = trainer.read_features(sample).numpy()
    assert features.shape[0] == 3
    assert not features[:, 0].any() and not features[:, 1106].any()
    assert features[:, 1] == pytest.approx(np.full(3, np.arcsinh(1.)))
    assert features[:, 1107].all()
    block(tmp_path / "second.npz", [40000])
    with pytest.raises(ValueError, match="Reloj"):
        trainer.read_features(sample)


def test_token_length_independent_of_time_axis(tmp_path):
    sample = sequence(tmp_path)

    class Tokenizer:
        def encode(self, text, *, add_bos, add_eos):
            assert text == "un ejemplo" and add_bos and add_eos
            return [1, 4, 5, 6, 2]

    x, tokens, _, _, _ = trainer.TensorDataset([sample], Tokenizer())[0]
    assert x.shape[0] == 3 and tokens.tolist() == [1, 4, 5, 6, 2]


def test_duplicate_recording_and_space_mismatch():
    def item(key, recording, space):
        return dict(pair=dict(clip_id=key, recording=recording), index=dict(spaces_sha256=space))
    a = item("a", "one", "same")
    with pytest.raises(ValueError, match="repetido"):
        trainer.check_splits([a, a], [])
    with pytest.raises(ValueError, match="grabación"):
        trainer.check_splits([a], [item("b", "one", "same")])
    with pytest.raises(ValueError, match="espacios"):
        trainer.check_splits([a], [item("b", "two", "other")])


def test_predict_checks_tensor_layout_and_checkpoint_before_generation(tmp_path, monkeypatch):
    from visualization_tools.lsa_tensor_studio import packages, predict_h553

    class Unlabeled:
        data = {"frames": 3}

        def derived(self, *, verify):
            assert verify
            return {"schema": "lsa-studio-tensors/1", "frames": 3, "spaces_sha256": "a" * 64}

    monkeypatch.setattr(packages, "Package", lambda path, verify: Unlabeled())
    contract = dict(schema="lsa-h553-seq2seq/1", fields=trainer.FIELDS, transform="asinh+mask,delta+transition",
                    spaces_sha256="b" * 64, dataset="lsat", task="translation", target_unit="complete_video_published_text")
    packages.write_json(tmp_path / "derived.json", {})
    packages.write_json(tmp_path / "contrato.json", contract)
    with pytest.raises(ValueError, match="espacios"):
        predict_h553.predict(tmp_path, tmp_path)
    packages.write_json(tmp_path / "contrato.json", {**contract, "spaces_sha256": "a" * 64})
    packages.write_json(tmp_path / "recibo.json", {"checkpoint_sha256": "0" * 64})
    (tmp_path / "ultimo.pt").write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="checkpoint difiere"):
        predict_h553.predict(tmp_path, tmp_path)
