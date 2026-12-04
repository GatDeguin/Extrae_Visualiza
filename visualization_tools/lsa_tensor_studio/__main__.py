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


def parser():
    result = argparse.ArgumentParser(description="Estudio local de puntos y tensores para LSA.")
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
    root = args.output.expanduser().resolve()
    model = args.model.expanduser().resolve()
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
        request.update(paths=[args.path], roi=args.roi, track_receipt=args.track_receipt,
                       stride=args.stride, subtitle=args.subtitle)
    else:
        request.update(paths=args.paths, batch_manifest=args.manifest)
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
