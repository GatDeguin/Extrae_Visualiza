"""Export a verified local H553 package for playback in the static corpus viewer."""
import argparse
from pathlib import Path

import numpy as np

from . import library, packages, subtitles
from .jobs import frame_metadata


def portable_frame(arrays, offset, width, height):
    row = {key: values[offset] for key, values in arrays.items()}
    if tuple(row["image_size"]) != (width, height):
        raise ValueError("La resolución cambió dentro de la secuencia.")
    xyz, valid, usable = row["native_xyz"], row["native_valid"], row["point_usable"]
    points = []
    for index in np.flatnonzero(valid[:, :2].all(axis=1)):
        x, y, z = xyz[index]
        point = [int(index), float(x), float(y), float(z) if valid[index, 2] else None]
        if not usable[index]:
            point.append(0)
        points.append(point)
    meta = frame_metadata(row, offset)
    result = {key:meta[key] for key in ("timestamp_us","segment_id","time_valid")}
    result.update(index=meta["frame_index"],points=points)
    if meta["face_expression"]:
        result["face_expression"] = meta["face_expression"]
    if "pose_world_xyz" in row and "hand_world_xyz" in row:
        pose = row["pose_world_valid"] & usable[:33, None]
        hands = row["hand_world_valid"] & usable[511:].reshape(2, 21, 1)
        if pose.any() or hands.any():
            result["world"] = {
                "pose":np.where(pose,row["pose_world_xyz"],None).tolist(),
                "hands":np.where(hands,row["hand_world_xyz"],None).tolist(),
            }
    return result


def export_sequence(package, descriptor):
    package.verify()
    row = package.dataset_row()
    if not row or row.get("source_video_sha256") != package.data["source"].get("sha256"):
        raise ValueError("El paquete necesita una referencia con la huella de su video.")
    dataset = {"LSA-T":"lsat", "LSA64":"lsa64"}.get(descriptor.get("corpus"))
    split = descriptor.get("official_split")
    if not dataset or split not in {"train","dev","test"}:
        raise ValueError("Se necesita una referencia con corpus y partición del catálogo.")
    width, height = package.data["image_size"]
    frames = []
    for _, arrays in package.chunks():
        packages.validate_points(arrays)
        frames.extend(portable_frame(arrays, i, width, height) for i in range(len(arrays["frame_index"])))
    track = subtitles.get_subtitles(package) if dataset == "lsat" else {}
    cues = [] if track.get("timing") == "whole_turn" else track.get("cues", [])
    return dict(schema="lsa-pages-sequence/1", dataset=dataset, id=row["clip_id"], split=split,
                local_role=descriptor.get("local_role"), task=descriptor["task"], text=descriptor["text"],
                points_sha256=package.data["points_sha256"], source_video_sha256=row["source_video_sha256"],
                width=width, height=height, frames=frames, cues=cues, word_sign_alignment=None)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--package", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    args = cli.parse_args()
    package = packages.Package(args.package)
    descriptor = library.descriptor(package, library.index(args.package.parent).get(args.package.name))
    args.output.parent.mkdir(parents=True,exist_ok=True)
    packages.write_json(args.output, export_sequence(package, descriptor))


if __name__ == "__main__":
    main()
