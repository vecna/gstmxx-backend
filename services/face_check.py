#!/usr/bin/env python3
"""
Count the faces in JPEG pictures with the MediaPipe FaceLandmarker.

services/faceCheck.js starts this program for one face-set submission. The
pictures come on standard input and never touch the disk:

  line 1   JSON: {"sizes": [bytes of picture 1, bytes of picture 2, ...]}
  then     the pictures, one after the other

The answer is one JSON line on standard output:

  {"ok": true, "results": [{"faces": 1, "width": 512, "height": 512}, ...]}

`faces` is -1 when the picture cannot be decoded. `--self-test` loads the model
and answers {"ok": true} with no picture: the server uses it at start-up.

Requires: pip install mediapipe (it brings numpy and OpenCV).
The model is the same face_landmarker.task file that the lab uses in the browser.
"""
import json
import os
import sys

os.environ.setdefault('TF_CPP_MIN_LOG_LEVEL', '3')
os.environ.setdefault('GLOG_minloglevel', '3')


def fail(message):
    sys.stdout.write(json.dumps({'ok': False, 'message': message}) + '\n')
    sys.exit(0)


def main():
    args = sys.argv[1:]
    self_test = '--self-test' in args
    paths = [a for a in args if not a.startswith('--')]
    if len(paths) != 1:
        fail('usage: face_check.py <face_landmarker.task> [--self-test]')
    model = paths[0]
    if not os.path.isfile(model):
        fail(f'model file not found: {model}')
    try:
        import cv2
        import mediapipe as mp
        import numpy as np
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision
    except Exception as error:  # noqa: BLE001
        fail(f'MediaPipe for Python is not installed: {error}')

    try:
        options = vision.FaceLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=model),
            running_mode=vision.RunningMode.IMAGE,
            # Two, to see a picture that shows more than one person.
            num_faces=2,
        )
        landmarker = vision.FaceLandmarker.create_from_options(options)
    except Exception as error:  # noqa: BLE001
        fail(f'the face model did not load: {error}')

    if self_test:
        landmarker.close()
        sys.stdout.write(json.dumps({'ok': True, 'mediapipe': getattr(mp, '__version__', None)}) + '\n')
        return

    stream = sys.stdin.buffer
    try:
        header = json.loads(stream.readline().decode('utf-8'))
        sizes = [int(n) for n in header['sizes']]
    except Exception as error:  # noqa: BLE001
        fail(f'bad header: {error}')
    if len(sizes) > 32 or any(n <= 0 or n > 8 * 1024 * 1024 for n in sizes):
        fail('bad sizes')

    results = []
    for size in sizes:
        data = stream.read(size)
        if len(data) != size:
            fail('the input ended before the last picture')
        picture = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
        if picture is None:
            results.append({'faces': -1, 'width': None, 'height': None})
            continue
        rgb = np.ascontiguousarray(cv2.cvtColor(picture, cv2.COLOR_BGR2RGB))
        found = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
        results.append({'faces': len(found.face_landmarks), 'width': int(picture.shape[1]), 'height': int(picture.shape[0])})
    landmarker.close()
    sys.stdout.write(json.dumps({'ok': True, 'results': results}) + '\n')


if __name__ == '__main__':
    main()
