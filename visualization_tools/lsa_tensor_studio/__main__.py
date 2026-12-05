"""Command line entry point for the desktop extractor and viewer."""

from __future__ import annotations

import argparse
import json
import logging
import signal
import sys
import threading
from pathlib import Path

from . import jobs, packages


def model_options(command):
    command.add_argument("--device", help="cpu o cuda. Por defecto usa la GPU disponible.")
    command.add_argument("--slt-root", type=Path, help="Directorio de SLT_LSA que contiene training_tools.")


def training_options(command):
    model_options(command)
    command.add_argument("--train", type=Path, nargs="+", required=True)
    command.add_argument("--dev", type=Path, nargs="+", default=[])
    command.add_argument("--output", type=Path, required=True, help="Nueva carpeta de corrida.")
    command.add_argument("--epochs", type=int, default=1)
    command.add_argument("--batch-size", type=int, default=4)


def parser():
    result = argparse.ArgumentParser(prog="lsa-tensor-studio", description="Estudio local de puntos y tensores para LSA.")
    result.add_argument("--output", type=Path, default=jobs.DEFAULT_OUTPUT, help="Directorio de paquetes.")
    result.add_argument("--model", type=Path, default=jobs.DEFAULT_MODEL, help="Modelo MediaPipe Holistic Tasks local.")
    sub = result.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve", help="Abrir el visor en la PC o compartirlo por Wi-Fi local.")
    serve.add_argument("--port", type=int, default=8767)
    serve.add_argument("--wifi", metavar="IP[/PREFIJO]", help="Compartir la consulta por una interfaz IPv4 privada.")
    file = sub.add_parser("video", help="Extraer y convertir un video.")
    file.add_argument("path")
    file.add_argument("--roi", type=int, nargs=4)
    file.add_argument("--track-receipt")
    file.add_argument("--stride", type=int, default=1)
    file.add_argument("--subtitle")
    file.add_argument("--reference-subtitles", type=Path, help="SRT o VTT cuyo texto corresponde a toda esta secuencia.")
    file.add_argument("--recording", help="Grabación de origen para comprobar las particiones.")
    file.add_argument("--split", choices=("train", "dev", "test"))
    batch = sub.add_parser("batch", help="Procesar videos, carpetas o un manifiesto.")
    batch.add_argument("paths", nargs="*")
    batch.add_argument("--manifest")
    camera = sub.add_parser("camera", help="Capturar webcam y sellar puntos al detener con Ctrl+C.")
    camera.add_argument("--camera", type=int, default=0)
    camera.add_argument("--seconds", type=float)
    camera.add_argument("--roi", type=int, nargs=4)
    for command in (file, batch, camera):
        command.add_argument("--profile", choices=("tasks", "legacy"), default="tasks")
        command.add_argument("--points-only", action="store_true")
    convert = sub.add_parser("convert", help="Regenerar tensores a partir de un paquete de puntos.")
    convert.add_argument("package", help="Identificador o ruta del paquete.")
    surface = sub.add_parser("measure-hands", help="Medir bordes y evidencia de uñas en el video original.")
    surface.add_argument("package", help="Identificador o ruta del paquete.")
    classic = sub.add_parser("import-h553", help="Importar archivos históricos cotejados.")
    classic.add_argument("kp79")
    classic.add_argument("h553")
    classic.add_argument("--receipt", required=True)
    classic.add_argument("--video")
    classic.add_argument("--fps", type=float)
    verify = sub.add_parser("verify", help="Volver a calcular las huellas del paquete.")
    verify.add_argument("package", help="Identificador o ruta del paquete.")
    export = sub.add_parser("export-sequence", help="Guardar la secuencia H553 para reproducirla en Pages.")
    export.add_argument("package")
    export.add_argument("--save", type=Path, required=True)
    train = sub.add_parser("train", help="Entrenar sobre índices de tensores y referencias de una tarea.")
    training_options(train)
    predict = sub.add_parser("predict", help="Generar una hipótesis a partir de los tensores H553.")
    model_options(predict)
    predict.add_argument("package")
    predict.add_argument("--run", type=Path, required=True, help="Carpeta de la corrida entrenada.")
    predict.add_argument("--max-tokens", type=int, default=64, help="Límite de tokens generados.")
    predict.add_argument("--save", type=Path, help="Guardar el resultado JSON para el visor.")
    hub = sub.add_parser("repos-train", help="Vincular el catálogo local de repos_train, videos y tensores H553.")
    hub.add_argument("--catalog", type=Path, required=True, help="Carpeta docs/catalog de repos_train.")
    hub.add_argument("--dataset", choices=("lsa64", "lsat"), required=True)
    hub.add_argument("--split", choices=("train", "dev", "test"), required=True)
    hub.add_argument("--cache-manifest", type=Path, nargs="+", metavar="JSONL",
                     help="Manifiestos RGB de repos_train. Con --packages coteja y reutiliza los tensores existentes.")
    hub.add_argument("--packages", type=Path, nargs="+", metavar="DIR",
                     help="Paquetes H553 existentes. Para LSA64 acompañar con --cache-manifest.")
    hub.add_argument("--annotations", type=Path, metavar="CSV",
                     help="LSA-T: meta.csv oficial o annotations.csv de GloSL, verificado por SHA-256.")
    hub.add_argument("--track-receipts", type=Path, metavar="DIR",
                     help="Al extraer LSA-T desde caché: directorio de recibos de identidad <clip_id>.json.")
    hub.add_argument("--track-archives-root", type=Path, metavar="DIR",
                     help="Directorio base para rutas NPZ relativas en los recibos. Por defecto, junto al recibo.")
    hub.add_argument("--local-partition", type=Path, metavar="JSON",
                     help="LSA-T: manifiesto local de ajuste o desarrollo sobre Train de repos_train.")
    hub.add_argument("--stride", type=int, default=1)
    hub.add_argument("--index", required=True, type=Path, help="Archivo JSONL de salida para esa partición.")
    return result


def resolve_package(path, root):
    candidate = Path(path)
    if candidate.is_dir():
        return candidate.resolve()
    return root / packages.asset_name(path)


def emit(data):
    print(json.dumps(data, ensure_ascii=False, allow_nan=False), flush=True)


def main(argv=None):
    args = parser().parse_args(argv)
    if args.command == "train":
        from .train_h553 import train_run
        train_run(args)
        return 0
    root = args.output.expanduser().resolve()
    model = args.model.expanduser().resolve()
    if args.command in {"export-sequence", "predict"}:
        path = resolve_package(args.package, root)
        if args.command == "predict":
            from .predict_h553 import predict
            result = predict(path, args.run, args.slt_root, args.device, args.max_tokens)
        else:
            from . import library, web_sequence
            package = packages.Package(path)
            descriptor = library.descriptor(package, library.index(path.parent).get(path.name))
            result = web_sequence.export_sequence(package, descriptor)
        if args.save:
            args.save.parent.mkdir(parents=True, exist_ok=True)
            packages.write_json(args.save, result, replace=False)
        emit(result if args.command == "predict" else {"path": str(args.save.resolve()), "frames": len(result["frames"])})
        return 0
    if args.command == "repos-train":
        from .repos_train import integrate
        emit(integrate(args, root, model))
        return 0
    if args.command == "measure-hands":
        from .hand_appearance import measure_package
        emit(measure_package(packages.Package(resolve_package(args.package, root))))
        return 0
    if args.command == "serve":
        from .server import serve
        serve(jobs.JobRunner(root, model), args.port, wifi=args.wifi)
        return 0
    if args.command in {"verify", "convert"}:
        path = resolve_package(args.package, root)
        if args.command == "convert":
            jobs.convert_package(path)
        package = packages.Package(path, verify=True)
        if package.card()["has_tensors"]:
            package.derived(verify=True)
        emit({**package.card(), "path": str(path), "verified": True})
        return 0
    if args.command == "import-h553":
        path = jobs.import_h553(args.kp79, args.h553, args.receipt, args.video, root, args.fps)
        jobs.convert_package(path)
        emit({**packages.Package(path).card(), "path": str(path)})
        return 0
    if args.command == "camera":
        stop = threading.Event()
        if args.seconds is not None and args.seconds <= 0:
            raise ValueError("La duración de captura debe ser positiva.")
        timer = threading.Timer(args.seconds, stop.set) if args.seconds else None
        handler = signal.signal(signal.SIGINT, lambda *_: stop.set())
        try:
            if timer:
                timer.start()
            path, _ = jobs.run_capture("camera", args.camera, root, model, args.profile, stop,
                                       lambda count: None, roi=jobs.roi_tuple(args.roi))
        finally:
            if timer:
                timer.cancel()
            signal.signal(signal.SIGINT, handler)
        if path is None:
            emit({"state": "paused", "message": "La sesión terminó antes de capturar cuadros."})
            return 1
        if not args.points_only:
            jobs.convert_package(path)
        emit({**packages.Package(path).card(), "path": str(path)})
        return 0
    runner = jobs.JobRunner(root, model)
    request = {"mode": args.command, "profile": args.profile, "convert": not args.points_only}
    if args.command == "video":
        request.update(paths=[str(Path(args.path).resolve())], roi=args.roi,
                       track_receipt=str(Path(args.track_receipt).resolve()) if args.track_receipt else None,
                       stride=args.stride, subtitle=args.subtitle, split=args.split, recording=args.recording,
                       reference_subtitles=str(args.reference_subtitles.resolve()) if args.reference_subtitles else None)
    else:
        request.update(paths=[str(Path(p).resolve()) for p in args.paths],
                       batch_manifest=str(Path(args.manifest).resolve()) if args.manifest else None)
    runner.start(request)
    try:
        while runner.thread.is_alive():
            runner.thread.join(timeout=.25)
    except KeyboardInterrupt:
        runner.stop()
        runner.thread.join()
    report = runner.state()["job"]
    report.pop("latest", None)
    emit(report)
    return 0 if report["state"] == "complete" else 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    logging.basicConfig(level=logging.WARNING, format="%(message)s")
    try:
        raise SystemExit(main())
    except (ValueError, OSError, KeyError) as error:
        emit({"state": "error", "message": str(error)})
        raise SystemExit(1) from error
