"""Keep MediaPipe and video decoding failures inside one capture process."""

from __future__ import annotations

import multiprocessing
import time
from pathlib import Path


def preview_payload(frame, row, index):
    import cv2
    from .jobs import json_frame

    image = frame.bgr
    if image.shape[1] > 1160:
        ratio = 1160 / image.shape[1]
        image = cv2.resize(image, (1160, max(1, round(image.shape[0] * ratio))))
    success, jpeg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 75])
    if success:
        return json_frame(row, index), jpeg.tobytes()
    return None


def worker(connection, stop, mode, input_value, root, model, profile, roi, show_preview):
    from .hand_motion import LiveMotion
    from .jobs import extract_camera, extract_video

    last_preview = 0.0
    motion = LiveMotion() if show_preview else None

    def progress(count):
        connection.send(("progress", count))

    def preview(frame, row, index):
        nonlocal last_preview
        motion.append(row)
        now = time.perf_counter()
        if now - last_preview < .065:
            return
        last_preview = now
        payload = preview_payload(frame, row, index)
        if payload is not None:
            payload[0]["hand_motion"] = motion.latest()
            connection.send(("preview", payload))

    try:
        live = preview if show_preview else None
        if mode == "camera":
            path = extract_camera(input_value, root, model, profile, stop, progress, live, roi)
            result = (path, False)
        else:
            result = extract_video(input_value, root, model, profile, stop, progress, live)
        connection.send(("result", result))
    except Exception as error:
        connection.send(("error", str(error)))
    finally:
        connection.close()


def run_capture(mode, input_value, root: Path, model: Path, profile, stop, progress, preview=None, roi=None):
    ctx = multiprocessing.get_context("spawn")
    receiver, sender = ctx.Pipe(duplex=False)
    child_stop = ctx.Event()
    child = ctx.Process(target=worker, args=(sender, child_stop, mode, input_value, root, model, profile,
                                             roi, preview is not None), name=f"lsa-{mode}", daemon=True)
    started = False
    requested = None
    result = None
    error = None
    received = False
    try:
        child.start()
        started = True
        sender.close()
        while True:
            if stop.is_set() and requested is None:
                child_stop.set()
                requested = time.monotonic()
            if requested is not None and time.monotonic() - requested > 12:
                break
            try:
                if not receiver.poll(.1):
                    if not child.is_alive():
                        break
                    continue
                message, value = receiver.recv()
            except EOFError:
                break
            except OSError as pipe_error:
                if getattr(pipe_error, "winerror", None) not in {109, 232, 233}:
                    raise
                break
            if message == "progress":
                progress(value)
            elif message == "preview" and preview is not None:
                preview(*value)
            elif message == "result":
                result, received = value, True
                break
            elif message == "error":
                error = value
                break
    finally:
        receiver.close()
        sender.close()
        if started:
            child.join(timeout=1)
            if child.is_alive():
                child.terminate()
                child.join(timeout=3)
            exit_code = child.exitcode
            child.close()
    if error is not None:
        raise ValueError(error)
    if received and exit_code == 0:
        return result
    if stop.is_set() and not received:
        return None, False
    raise ValueError(f"El proceso del detector terminó antes de sellar el archivo (código {exit_code}).")
