"""Generate from a sealed visual sequence with the artifacts of one H553 run."""
import hashlib
import sys
from types import SimpleNamespace

import sentencepiece as spm
import torch

from . import packages, repos_train
from .train_h553 import FIELDS, read_features, research_directory


@torch.inference_mode()
def predict(path, run, slt_root=None, device=None, max_tokens=64):
    if not 1 <= max_tokens <= 4095:
        raise ValueError("El límite de generación debe estar entre 1 y 4095 tokens.")
    package = packages.Package(path, verify=True)
    tensor_digest = packages.sha256(path / "derived.json")
    index = package.derived(verify=True)
    contract = packages.read_json(run / "contrato.json")
    if (contract["schema"] != "lsa-h553-seq2seq/1" or contract["fields"] != list(map(list, FIELDS))
            or contract["transform"] != "asinh+mask,delta+transition"
            or contract["spaces_sha256"] != index["spaces_sha256"] or index["schema"] != "lsa-studio-tensors/1"):
        raise ValueError("Los espacios o canales del checkpoint difieren de los tensores.")
    tasks = {**repos_train.TASKS, "studio": repos_train.TASKS["lsat"]}
    if tasks.get(contract["dataset"]) != (contract["task"], contract["target_unit"]):
        raise ValueError("La tarea del modelo no corresponde a su corpus.")
    if index["frames"] != package.data["frames"] or not 1 <= index["frames"] <= 4096:
        raise ValueError("El modelo admite de 1 a 4096 instantes en una secuencia completa.")

    checkpoint = run / "ultimo.pt"
    receipt = packages.read_json(run / "recibo.json")
    digest = packages.sha256(checkpoint)
    if digest != receipt["checkpoint_sha256"]:
        raise ValueError("El checkpoint difiere del recibo de entrenamiento.")
    saved = torch.load(checkpoint, weights_only=True, map_location="cpu")
    vocab = (run / "vocabulario.model").read_bytes()
    if (packages.canonical(saved["contract"]) != packages.canonical(contract)
            or saved["epoch"] != receipt["history"][-1]["epoch"] or saved["vocab"] != vocab
            or hashlib.sha256(vocab).hexdigest() != contract["vocab_sha256"]):
        raise ValueError("El contrato, la época o el vocabulario difieren del checkpoint.")
    research = research_directory(slt_root)
    if packages.sha256(research / "train_lsa_char_transformer.py") != contract["model_code_sha256"]:
        raise ValueError("El código del modelo difiere de la revisión usada en la corrida.")
    sys.path.insert(0, str(research))
    from train_lsa_char_transformer import build_model

    inputs = read_features(dict(folder=path / index["directory"], index=index, pair={"package_id": path.name}))
    if packages.sha256(path / "derived.json") != tensor_digest:
        raise ValueError("El paquete cambió durante la lectura de sus tensores. Volvé a ejecutar la predicción.")
    if inputs.shape[1] != contract["input_width"]:
        raise ValueError("La dimensión de entrada difiere de la del modelo.")
    tokenizer = spm.SentencePieceProcessor(model_proto=vocab)
    model = build_model(dict(torch=torch, nn=torch.nn), inputs.shape[1], tokenizer.vocab_size(),
                        tokenizer.pad_id(), SimpleNamespace(**contract["model"]))
    model.load_state_dict(saved["model"])
    device = device or ("cuda" if torch.cuda.is_available() else "cpu")
    model.to(device).eval()
    x = inputs.unsqueeze(0).to(device)
    padding = torch.zeros(x.shape[:2], device=device, dtype=torch.bool)
    ids = model.generate(x, padding, tokenizer.bos_id(), tokenizer.eos_id(), max_tokens + 1, 0)[0, 1:].tolist()
    finished = tokenizer.eos_id() in ids
    tokens = ids[:ids.index(tokenizer.eos_id())] if finished else ids
    return dict(schema="lsa-h553-prediction/1", package_id=path.name, frames=index["frames"],
                points_sha256=index["points_sha256"], tensor_index_sha256=tensor_digest,
                spaces_sha256=index["spaces_sha256"], dataset=contract["dataset"], task=contract["task"],
                checkpoint_sha256=digest, epoch=saved["epoch"], max_tokens=max_tokens,
                stop="eos" if finished else "token_limit", tokens=tokens, text=tokenizer.decode(tokens))
