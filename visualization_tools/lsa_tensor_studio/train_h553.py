"""Train the SLT_LSA sequence translator directly on versioned H553 tensor packages."""
import argparse
import io
import json
import shutil
import sys
import re
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import sentencepiece as spm
import torch
from torch import nn
from torch.utils.data import DataLoader

from . import packages, repos_train


# Each observed coordinate has its own validity bit. These names also define the checkpoint layout.
FIELDS = (
    ("point_image_xy", "point_image_valid"), ("point_signing_xy", "point_signing_valid"),
    *((name, name + "_valid") for name in (
        "point_native_z", "hand_left_local_xyz", "hand_right_local_xyz", "face_blendshapes",
        "region_hand_left", "region_hand_right", "region_mouth", "region_eye_left", "region_eye_right",
        "region_brow_left", "region_brow_right", "descriptors", "relations", "energy",
        "motion_second_moment", "lagged_covariance",
    )),
)


def sample_metadata(row, pair, pkg, split):
    schema = row["schema"]
    linked = schema in {"lsa-repos-train-pair/1", "lsa-repos-train-pair/2"}
    v2 = schema == "lsa-repos-train-pair/2"
    # Early individual Studio packages carried class/participant/repetition only in the LSA64 clip ID.
    dataset = row.get("dataset")
    if not dataset and not linked:
        if repos_train.LSA64_ID.fullmatch(pair.get("clip_id") or ""):
            dataset = "lsa64"
        elif pair.get("track") or pair.get("provenance") in {
                "repos_train_video_manifest", "published_subtitle_technical_review_only", "viewer_approved_subtitle"}:
            dataset = "lsat"
        else:
            dataset = "studio"
    if dataset not in repos_train.TASKS and (linked or dataset != "studio"):
        raise ValueError(f"Corpus desconocido: {dataset}.")
    task, unit = repos_train.TASKS.get(dataset, ("translation", "complete_video_published_text"))
    if dataset != "lsa64" and pair["target_unit"] != unit:
        raise ValueError("La unidad del objetivo no corresponde al corpus de traducción.")
    if row["split"] != split or split not in {"train", "dev", "test"}:
        raise ValueError(f"Partición incompatible: se solicitó {split}.")
    catalog_split = row["catalog_split"] if v2 else row["split"] if linked else None
    protocol = row["split_protocol"] if v2 else "repos_train" if linked else "package_declared"
    if linked and (row.get("catalog_index_sha256") != repos_train.INDEX_SHA
                   or row.get("catalog_commit") != repos_train.CATALOG_COMMIT):
        raise ValueError("La revisión del catálogo difiere de la fijada.")
    if v2:
        if (row.get("task") != task or row.get("target_unit") != unit
                or row.get("package_split") != pair["split"] or row.get("frames") != pkg.data["frames"]
                or row.get("native_points") != 553 or protocol not in {"repos_train", "local_from_catalog_train"}):
            raise ValueError("La tarea, la partición o el espacio del índice difieren del paquete.")
        if protocol == "local_from_catalog_train":
            if (dataset != "lsat" or split == "test" or catalog_split != "train"
                    or pair["split"] not in {"train", "dev"} or not row.get("recording_family")
                    or not re.fullmatch("[a-f0-9]{64}", row.get("local_partition_sha256") or "")):
                raise ValueError("La partición local sólo admite muestras de Train del catálogo.")
        elif (row["split"] != catalog_split or row.get("local_partition_sha256") is not None
              or pair["split"] not in {"train", "dev", "test"} or (pair["split"] == "test" and split != "test")
              or (dataset == "lsa64" and split != pair["split"])):
            raise ValueError("Partición de catálogo incompatible con el paquete.")
    result = {**pair, "dataset": dataset, "task": task, "target_unit": unit, "split": split,
              "catalog_split": catalog_split, "split_protocol": protocol, "recording_family": row.get("recording_family")}
    if dataset == "lsa64":
        identity = repos_train.class_identity(pair["clip_id"])
        if (repos_train.signer_split(identity["signer"]) != split or pair.get("published_spans")
                or any(k in row and row[k] != v for k, v in identity.items())
                or (v2 and not identity.keys() <= row.keys())):
            raise ValueError("Clase, participante, repetición o partición LSA64 incompatibles con el ID.")
        result.update(identity)
    elif dataset == "lsat":
        identity = pkg.data["source"].get("identity") or {}
        receipt = identity.get("receipt_sha256") or pkg.data.get("options", {}).get("receipt_sha256")
        if (not pair.get("recording") or not identity.get("track") or pair.get("track") != identity["track"]
                or not re.fullmatch("[a-f0-9]{64}", receipt or "")
                or (v2 and row.get("identity_receipt_sha256") != receipt)):
            raise ValueError("Falta evidencia de grabación o pista individual en LSA-T.")
    return result


def read_indexes(paths, split):
    """Open local Studio pairs or the multi-package indexes written by repos-train."""
    samples = []
    for path in paths:
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            schema = row["schema"]
            if schema in {"lsa-repos-train-pair/1", "lsa-repos-train-pair/2"}:
                folder = (path.parent / row["package_path"]).resolve()
                if packages.sha256(folder / "derived.json") != row["tensor_index_sha256"]:
                    raise ValueError(f"Índice de tensores alterado en {folder.name}.")
            elif schema == "lsa-studio-pair/1":
                folder = path.parent.resolve()
            else:
                raise ValueError(f"Índice de entrenamiento desconocido en {path}.")
            pair = packages.read_json(folder / "dataset.jsonl")
            overlays = {"schema", "target_unit", "split"} if schema == "lsa-repos-train-pair/2" else {"schema"}
            if any(row.get(k) != value for k, value in pair.items() if k not in overlays):
                raise ValueError(f"La referencia del índice difiere del paquete {folder.name}.")
            if schema == "lsa-repos-train-pair/2" and (
                    packages.sha256(folder / "dataset.jsonl") != row.get("package_pair_sha256")
                    or packages.sha256(folder / "manifest.json") != row.get("package_manifest_sha256")):
                raise ValueError(f"Huella de referencia o manifiesto alterada en {folder.name}.")
            pkg = packages.Package(folder, verify=True)
            derived = pkg.derived(verify=True)
            original = pkg.data.get("options", {}).get("subtitle") or {}
            if any(pair.get(key) != value for key, value in original.items()):
                raise ValueError(f"El texto o la partición difieren del manifiesto de extracción en {folder.name}.")
            if (pair["schema"] != "lsa-studio-pair/1" or pair["package_id"] != folder.name
                    or pair["points_sha256"] != derived["points_sha256"]
                    or pair["source_video_sha256"] != pkg.data["source"].get("sha256")
                    or pair["tensors_index"] != "derived.json" or derived["schema"] != "lsa-studio-tensors/1"
                    or derived["frames"] != pkg.data["frames"] or not pair["text"].strip()
                    or pair["target_unit"] not in {"complete_video_published_text", "isolated_sign_class"}
                    or pair["word_sign_alignment"] is not None):
                raise ValueError(f"Par tensorial o partición incompatible en {folder.name} ({split}).")
            target = sample_metadata(row, pair, pkg, split)
            samples.append(dict(pair=target, folder=folder / derived["directory"], index=derived))
    if paths and not samples:
        raise ValueError(f"El índice {split} está vacío.")
    return samples


def check_splits(train, dev):
    samples = train + dev
    for key in ("source_video_sha256", "points_sha256", "clip_id"):
        ids = [s["pair"][key] for s in samples if s["pair"].get(key)]
        if len(set(ids)) != len(ids):
            raise ValueError(f"Ejemplo repetido en los índices ({key}).")
    def recordings(rows):
        return {s["pair"]["recording"] for s in rows if s["pair"].get("recording")}
    if recordings(train) & recordings(dev):
        raise ValueError("Una grabación aparece tanto en entrenamiento como en desarrollo.")
    families = [{s["pair"]["recording_family"] for s in rows if s["pair"].get("recording_family")}
                for rows in (train, dev)]
    if families[0] & families[1]:
        raise ValueError("Una familia de grabaciones aparece tanto en entrenamiento como en desarrollo.")
    if len({(s["pair"].get("dataset"), s["pair"].get("task")) for s in samples}) > 1:
        raise ValueError("Usá corridas separadas para traducción LSA-T y clases de señas aisladas LSA64.")
    if len({s["pair"].get("split_protocol") for s in samples}) > 1:
        raise ValueError("Los índices mezclan protocolos de partición de catálogo, locales o de paquete.")
    def signers(rows):
        return {s["pair"]["signer"] for s in rows if s["pair"].get("dataset") == "lsa64"}
    if signers(train) & signers(dev):
        raise ValueError("Un participante LSA64 aparece tanto en entrenamiento como en desarrollo.")
    if len({s["index"]["spaces_sha256"] for s in samples}) != 1:
        raise ValueError("Los paquetes declaran espacios distintos. Convertí con el mismo esquema.")


def read_features(sample):
    blocks = []
    previous = None
    observed = False
    for chunk in sample["index"]["chunks"]:
        n = chunk["end"] - chunk["start"]
        with np.load(sample["folder"] / chunk["file"], allow_pickle=False) as arrays:
            times = arrays["timestamp_us"]
            if (times.shape != (n,) or np.any(np.diff(times) <= 0)
                    or (previous is not None and times[0] <= previous)):
                raise ValueError("Reloj discontinuo o desordenado en la secuencia H553.")
            previous = times[-1]
            parts = []
            for name, mask_name in FIELDS:
                values, mask = arrays[name], arrays[mask_name]
                if (values.shape != mask.shape or values.shape[0] != n or mask.dtype != np.bool_
                        or not np.isfinite(values[mask]).all()):
                    raise ValueError(f"Valores, máscara o dimensiones inválidos en {name}.")
                if name == "point_image_xy":
                    if values.shape[1:] != (553, 2):
                        raise ValueError("Se esperaba el espacio H553.")
                    observed |= bool(mask.any())
                # asinh preserves signed small distances while compressing large velocities and energies.
                signal = np.arcsinh(np.where(mask, values, 0)).astype(np.float32, copy=False)
                parts.extend((signal.reshape(n, -1), mask.reshape(n, -1)))
            delta, transition = arrays["delta_seconds"], arrays["good_transition"]
            if (delta.shape != (n,) or transition.shape != (n,) or transition.dtype != np.bool_
                    or not np.isfinite(delta).all() or (delta < 0).any()):
                raise ValueError("Máscara de transición o intervalo temporal inválido.")
            parts.extend((delta[:, None], transition[:, None]))
            blocks.append(np.concatenate(parts, axis=1, dtype=np.float32))
    if not observed:
        raise ValueError(f"Falta observación visual en {sample['pair']['package_id']}.")
    return torch.from_numpy(np.concatenate(blocks))


class TensorDataset:
    def __init__(self, samples, tokenizer):
        self.samples = samples
        self.tokenizer = tokenizer

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, index):
        sample = self.samples[index]
        pair = sample["pair"]
        tokens = self.tokenizer.encode(pair["text"], add_bos=True, add_eos=True)
        if max(len(tokens), sample["index"]["frames"]) > 4096:
            raise ValueError("La secuencia supera las 4096 posiciones del Transformer.")
        return read_features(sample), torch.tensor(tokens), pair["package_id"], pair["text"], 1.0


def run_epoch(model, batches, device, optimizer=None):
    model.train(optimizer is not None)
    loss_sum, token_count, steps = 0., 0, 0
    with torch.set_grad_enabled(optimizer is not None):
        for x, pad, prefix, target, *_ in batches:
            target = target.to(device)
            logits = model(x.to(device), pad.to(device), prefix.to(device))
            total = nn.functional.cross_entropy(logits.flatten(0, 1), target.flatten(), reduction="sum")
            if not torch.isfinite(total):
                raise FloatingPointError("Pérdida no finita.")
            count = int(target.ne(-100).sum().item())
            if optimizer is not None:
                optimizer.zero_grad(set_to_none=True)
                (total / count).backward()
                nn.utils.clip_grad_norm_(model.parameters(), 1., error_if_nonfinite=True)
                optimizer.step()
            steps += 1
            token_count += count
            loss_sum += total.item()
    return dict(nll=loss_sum / token_count, tokens=token_count, batches=steps)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", type=Path, nargs="+", required=True)
    parser.add_argument("--dev", type=Path, nargs="+", default=[])
    parser.add_argument("--output", type=Path, required=True, help="Nueva carpeta de corrida.")
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--slt-root", type=Path, default=Path(__file__).resolve().parents[2],
                        help="Raíz local del proyecto de investigación SLT_LSA.")
    args = parser.parse_args()
    if min(args.epochs, args.batch_size) < 1:
        parser.error("--epochs y --batch-size deben ser positivos.")
    research = args.slt_root.resolve() / "training_tools"
    if not (research / "train_lsa_char_transformer.py").is_file():
        parser.error("Indicá --slt-root con el directorio de SLT_LSA que contiene training_tools.")
    sys.path.insert(0, str(research))
    from train_lsa_char_transformer import build_model, make_collate

    train = read_indexes(args.train, "train")
    dev = read_indexes(args.dev, "dev")
    check_splits(train, dev)
    # Fit the text vocabulary exclusively on the training partition.
    buffer = io.BytesIO()
    spm.SentencePieceTrainer.train(sentence_iterator=(s["pair"]["text"] for s in train),
        model_writer=buffer, vocab_size=768, model_type="bpe", byte_fallback=True, hard_vocab_limit=False, num_threads=1,
        shuffle_input_sentence=False, pad_id=0, bos_id=1, eos_id=2, unk_id=3, minloglevel=2)
    vocab = buffer.getvalue()
    tokenizer = spm.SentencePieceProcessor(model_proto=vocab)
    torch.manual_seed(17)
    config = dict(d_model=96, nhead=4, encoder_layers=2, decoder_layers=2, dropout=.1, temporal_conv_layers=0)
    width = read_features(train[0]).shape[1]
    model = build_model(dict(torch=torch, nn=nn), width, tokenizer.vocab_size(), tokenizer.pad_id(),
                        SimpleNamespace(**config)).to(args.device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=.0003)
    collate = make_collate(torch, tokenizer.pad_id())
    training = DataLoader(TensorDataset(train, tokenizer), batch_size=args.batch_size, shuffle=True, collate_fn=collate)
    validation = DataLoader(TensorDataset(dev, tokenizer), batch_size=args.batch_size, collate_fn=collate)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    # AdamW stores two moments per parameter. Atomic replacement during later epochs
    # requires space for both the previous and the new checkpoint.
    weights_bytes = sum(p.numel() * p.element_size() for p in model.parameters())
    required = 3 * weights_bytes * min(args.epochs, 2) + 2 * 1024**2
    if shutil.disk_usage(args.output.parent).free < required:
        raise OSError(f"Elegí un volumen de salida con al menos {required / 1024**2:.0f} MiB libres.")
    args.output.mkdir(exist_ok=False)
    packages.atomic_bytes(args.output / "vocabulario.model", lambda f: f.write(vocab))
    contract = dict(schema="lsa-h553-seq2seq/1", fields=FIELDS, input_width=width, transform="asinh+mask,delta+transition",
                    dataset=train[0]["pair"]["dataset"], task=train[0]["pair"]["task"],
                    target_unit=train[0]["pair"]["target_unit"], split_protocol=train[0]["pair"]["split_protocol"],
                    spaces_sha256=train[0]["index"]["spaces_sha256"], model=config, seed=17,
                    model_code_sha256=packages.sha256(research / "train_lsa_char_transformer.py"),
                    trainer_sha256=packages.sha256(Path(__file__)), vocab_sha256=packages.sha256(args.output / "vocabulario.model"),
                    sources={str(p.resolve()): packages.sha256(p) for p in args.train + args.dev})
    packages.write_json(args.output / "contrato.json", contract)
    history = []
    for epoch in range(1, args.epochs + 1):
        result = dict(epoch=epoch, train=run_epoch(model, training, args.device, optimizer))
        if dev:
            result["dev"] = run_epoch(model, validation, args.device)
        history.append(result)
        checkpoint = dict(model=model.state_dict(), epoch=epoch, contract=contract, vocab=vocab,
                          optimizer=optimizer.state_dict())
        packages.atomic_bytes(args.output / "ultimo.pt", lambda f: torch.save(checkpoint, f))
        packages.write_json(args.output / "recibo.json", dict(history=history, train=len(train), dev=len(dev),
                            device=str(args.device), checkpoint_sha256=packages.sha256(args.output / "ultimo.pt")))
        print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
