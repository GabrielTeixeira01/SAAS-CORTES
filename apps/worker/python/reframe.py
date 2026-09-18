"""Bounded frontal-face tracking; no face identity or active-speaker inference."""
import json
import sys
import cv2


def track(request):
    cv2.setNumThreads(1)
    detector = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    capture = cv2.VideoCapture(request["path"])
    if not capture.isOpened() or detector.empty():
        raise RuntimeError("Face tracker could not open source or detector")
    points = []
    previous_center = None
    last_seen = -10
    current_x, current_y = 0.5, 0.5
    duration = request["endSeconds"] - request["startSeconds"]
    found = False
    try:
        for offset in range(0, max(1, int(duration)), 4):
            capture.set(cv2.CAP_PROP_POS_MSEC, (request["startSeconds"] + offset) * 1000)
            ok, frame = capture.read()
            if not ok:
                break
            height, width = frame.shape[:2]
            thumb = cv2.resize(frame, (480, max(1, round(height * 480 / width))))
            gray = cv2.equalizeHist(cv2.cvtColor(thumb, cv2.COLOR_BGR2GRAY))
            faces = detector.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(24, 24))
            target_x, target_y = current_x, current_y
            if len(faces):
                def score(face):
                    x, y, w, h = map(float, face)
                    center = ((x + w / 2) / thumb.shape[1], (y + h / 2) / thumb.shape[0])
                    distance = 0 if previous_center is None else abs(center[0] - previous_center[0]) + abs(center[1] - previous_center[1])
                    return (w * h) / (1 + 8 * distance)
                x, y, w, h = map(float, max(faces, key=score))
                cx, cy = (x + w / 2) / thumb.shape[1], (y + h / 2) / thumb.shape[0]
                previous_center = (cx, cy)
                scale = 1.1 * max(request["width"] / width, request["height"] / height)
                overflow_x = width * scale - request["width"]
                overflow_y = height * scale - request["height"]
                target_x = 0.5 if overflow_x < 1 else (cx * width * scale - request["width"] / 2) / overflow_x
                target_y = 0.5 if overflow_y < 1 else (cy * height * scale - request["height"] / 3) / overflow_y
                found = True
                last_seen = offset
            elif offset - last_seen > 8:
                target_x, target_y = 0.5, 0.5
                previous_center = None
            target_x, target_y = max(0, min(1, target_x)), max(0, min(1, target_y))
            # Avoid jitter for a stable face while responding to scene changes.
            alpha = 1 if not points or abs(target_x - current_x) > 0.4 else 0.65
            current_x += alpha * (target_x - current_x)
            current_y += alpha * (target_y - current_y)
            points.append({"time": offset, "x": round(current_x, 4), "y": round(current_y, 4)})
    finally:
        capture.release()
    return points if found else []


if __name__ == "__main__":
    print(json.dumps(track(json.loads(sys.argv[1]))))
