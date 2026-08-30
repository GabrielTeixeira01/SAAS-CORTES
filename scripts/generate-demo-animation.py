from __future__ import annotations

import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "apps" / "web" / "public"
OUTPUT = PUBLIC / "generation-demo-animation.mp4"
RAW_OUTPUT = PUBLIC / ".generation-demo-animation-raw.mp4"

WIDTH = 1280
HEIGHT = 720
FPS = 60
DURATION_SECONDS = 8

MAIN_VIDEO = PUBLIC / "generation-demo.mp4"
CLIP_VIDEOS = [
    PUBLIC / f"generation-demo-clip-{index}.mp4" for index in range(1, 6)
]


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    font_name = "arialbd.ttf" if bold else "arial.ttf"
    font_path = Path("C:/Windows/Fonts") / font_name
    return ImageFont.truetype(str(font_path), size)


FONT_SMALL = load_font(15, bold=True)
FONT_SYSTEM_BUTTON = load_font(14, bold=True)
FONT_BADGE = load_font(13, bold=True)


def rounded_mask(width: int, height: int, radius: int) -> np.ndarray:
    image = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, width - 1, height - 1), radius=radius, fill=255)
    return np.asarray(image)


def cover(frame: np.ndarray, width: int, height: int) -> np.ndarray:
    source_height, source_width = frame.shape[:2]
    scale = max(width / source_width, height / source_height)
    resized_width = max(width, round(source_width * scale))
    resized_height = max(height, round(source_height * scale))
    interpolation = cv2.INTER_LANCZOS4 if scale > 1 else cv2.INTER_AREA
    resized = cv2.resize(
        frame,
        (resized_width, resized_height),
        interpolation=interpolation,
    )
    x = (resized_width - width) // 2
    y = (resized_height - height) // 2
    cropped = resized[y : y + height, x : x + width]
    softened = cv2.GaussianBlur(cropped, (0, 0), 0.65)
    return cv2.addWeighted(cropped, 1.16, softened, -0.16, 0)


def remove_burned_captions(frame: np.ndarray) -> np.ndarray:
    """Crop the broadcast lower third and burned captions from the main demo."""
    clean_height = max(1, round(frame.shape[0] * 0.72))
    return frame[:clean_height]


def paste_rounded(
    canvas: np.ndarray,
    frame: np.ndarray,
    x: int,
    y: int,
    width: int,
    height: int,
    radius: int,
    opacity: float = 1.0,
) -> None:
    fitted = cover(frame, width, height)
    mask = rounded_mask(width, height, radius).astype(np.float32)[:, :, None] / 255
    mask *= min(1.0, max(0.0, opacity))
    destination = canvas[y : y + height, x : x + width]
    destination[:] = (fitted * mask + destination * (1 - mask)).astype(np.uint8)


def draw_pill(
    canvas: np.ndarray,
    box: tuple[int, int, int, int],
    color: tuple[int, int, int],
    radius: int,
) -> None:
    x1, y1, x2, y2 = box
    cv2.rectangle(canvas, (x1 + radius, y1), (x2 - radius, y2), color, -1)
    cv2.rectangle(canvas, (x1, y1 + radius), (x2, y2 - radius), color, -1)
    cv2.circle(canvas, (x1 + radius, y1 + radius), radius, color, -1)
    cv2.circle(canvas, (x2 - radius, y1 + radius), radius, color, -1)
    cv2.circle(canvas, (x1 + radius, y2 - radius), radius, color, -1)
    cv2.circle(canvas, (x2 - radius, y2 - radius), radius, color, -1)


def draw_rounded_outline(
    canvas: np.ndarray,
    box: tuple[int, int, int, int],
    radius: int,
    color: tuple[int, int, int],
    width: int = 1,
) -> None:
    image = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle(box, radius=radius, outline=color[::-1], width=width)
    canvas[:] = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def draw_video_shadow(
    canvas: np.ndarray,
    box: tuple[int, int, int, int],
    radius: int,
    prominent: bool = False,
) -> None:
    x1, y1, x2, y2 = box
    shadow_offset = 8 if prominent else 5
    shadow = canvas.copy()
    draw_pill(
        shadow,
        (x1 - 4, y1 + shadow_offset, x2 + 4, y2 + shadow_offset + 3),
        (0, 0, 0),
        radius + 3,
    )
    canvas[:] = cv2.addWeighted(shadow, 0.48, canvas, 0.52, 0)


def draw_video_frame(
    canvas: np.ndarray,
    box: tuple[int, int, int, int],
    radius: int,
) -> None:
    x1, y1, x2, y2 = box
    draw_rounded_outline(canvas, box, radius, (215, 215, 215), 2)
    draw_rounded_outline(
        canvas,
        (x1 + 2, y1 + 2, x2 - 2, y2 - 2),
        max(2, radius - 2),
        (72, 72, 72),
        1,
    )


def pil_text(
    canvas: np.ndarray,
    position: tuple[int, int],
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int],
    anchor: str | None = None,
) -> None:
    image = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(image)
    draw.text(position, text, font=font, fill=fill, anchor=anchor)
    canvas[:] = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def ease_in_out(value: float) -> float:
    value = min(1.0, max(0.0, value))
    return value * value * value * (value * (value * 6 - 15) + 10)


def ease_out_back(value: float) -> float:
    value = min(1.0, max(0.0, value))
    overshoot = 1.18
    shifted = value - 1
    return 1 + (overshoot + 1) * shifted**3 + overshoot * shifted**2


CURSOR_SOURCE = np.asarray(
    Image.open("C:/Windows/Cursors/aero_link.cur").convert("RGB")
)
CURSOR_MASK = CURSOR_SOURCE.max(axis=2)
CURSOR_POINTS = np.argwhere(CURSOR_MASK > 5)
CURSOR_TOP, CURSOR_LEFT = CURSOR_POINTS.min(axis=0)
CURSOR_BOTTOM, CURSOR_RIGHT = CURSOR_POINTS.max(axis=0) + 1
CURSOR_RGB = CURSOR_SOURCE[CURSOR_TOP:CURSOR_BOTTOM, CURSOR_LEFT:CURSOR_RIGHT]
CURSOR_ALPHA = (
    CURSOR_MASK[CURSOR_TOP:CURSOR_BOTTOM, CURSOR_LEFT:CURSOR_RIGHT]
    .astype(np.float32)
    / 255
)


def draw_hand_cursor(
    canvas: np.ndarray,
    hotspot_x: int,
    hotspot_y: int,
    scale: float = 0.62,
) -> tuple[int, int]:
    width = max(1, round(CURSOR_RGB.shape[1] * scale))
    height = max(1, round(CURSOR_RGB.shape[0] * scale))
    cursor = cv2.resize(
        cv2.cvtColor(CURSOR_RGB, cv2.COLOR_RGB2BGR),
        (width, height),
        interpolation=cv2.INTER_AREA,
    )
    alpha = cv2.resize(
        CURSOR_ALPHA,
        (width, height),
        interpolation=cv2.INTER_AREA,
    )[:, :, None]

    # The Windows link cursor hotspot is at the tip of the index finger.
    hotspot_offset_x = round((22 - CURSOR_LEFT) * scale)
    hotspot_offset_y = round((2 - CURSOR_TOP) * scale)
    x = hotspot_x - hotspot_offset_x
    y = hotspot_y - hotspot_offset_y
    x = min(max(0, x), WIDTH - width)
    y = min(max(0, y), HEIGHT - height)
    destination = canvas[y : y + height, x : x + width]
    destination[:] = (cursor * alpha + destination * (1 - alpha)).astype(np.uint8)
    return hotspot_x, hotspot_y


class LoopedVideoReader:
    """Read source frames against a real-time clock, independent of output FPS."""

    def __init__(self, path: Path) -> None:
        self.capture = cv2.VideoCapture(str(path))
        if not self.capture.isOpened():
            raise RuntimeError(f"Nao foi possivel abrir o video: {path}")
        self.fps = self.capture.get(cv2.CAP_PROP_FPS)
        self.frame_count = round(self.capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if self.fps <= 0 or self.frame_count <= 0:
            raise RuntimeError(f"Metadados de video invalidos: {path}")
        self.current_index = -1
        self.current_frame: np.ndarray | None = None

    def read_at(self, time_seconds: float) -> np.ndarray:
        target_index = int(max(0.0, time_seconds) * self.fps) % self.frame_count
        if target_index == self.current_index and self.current_frame is not None:
            return self.current_frame

        if target_index != self.current_index + 1:
            self.capture.set(cv2.CAP_PROP_POS_FRAMES, target_index)
        ok, frame = self.capture.read()
        if not ok:
            self.capture.set(cv2.CAP_PROP_POS_FRAMES, target_index)
            ok, frame = self.capture.read()
        if not ok:
            raise RuntimeError("Nao foi possivel ler um dos videos da demonstracao.")

        self.current_index = target_index
        self.current_frame = frame
        return frame

    def release(self) -> None:
        self.capture.release()


def background() -> np.ndarray:
    canvas = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
    canvas[:] = (3, 3, 3)
    center_x, center_y = WIDTH // 2, 290
    yy, xx = np.ogrid[:HEIGHT, :WIDTH]
    distance = np.sqrt((xx - center_x) ** 2 + (yy - center_y) ** 2)
    glow = np.clip(1 - distance / 570, 0, 1)[:, :, None]
    tint = np.zeros_like(canvas)
    tint[:] = (22, 22, 22)
    return (canvas * (1 - glow * 0.6) + tint * glow * 0.6).astype(np.uint8)


def render() -> None:
    sources = [MAIN_VIDEO, *CLIP_VIDEOS]
    missing = [str(path) for path in sources if not path.exists()]
    if missing:
        raise FileNotFoundError(f"Videos ausentes: {', '.join(missing)}")

    readers = [LoopedVideoReader(path) for path in sources]

    writer = cv2.VideoWriter(
        str(RAW_OUTPUT),
        cv2.VideoWriter_fourcc(*"mp4v"),
        FPS,
        (WIDTH, HEIGHT),
    )
    if not writer.isOpened():
        raise RuntimeError("Nao foi possivel criar o arquivo temporario da animacao.")

    try:
        for frame_number in range(FPS * DURATION_SECONDS):
            time = frame_number / FPS
            canvas = background()

            main_frame = readers[0].read_at(time)
            clean_main_frame = remove_burned_captions(main_frame)
            main_reveal = ease_out_back((time - 0.08) / 0.82)
            main_width = max(1, round(620 * (0.38 + 0.62 * main_reveal)))
            main_height = max(1, round(349 * (0.38 + 0.62 * main_reveal)))
            main_x = (WIDTH - main_width) // 2
            main_y = 18 + (349 - main_height) // 2
            draw_video_shadow(
                canvas,
                (main_x, main_y, main_x + main_width - 1, main_y + main_height - 1),
                max(5, round(14 * (0.38 + 0.62 * main_reveal))),
                prominent=True,
            )
            paste_rounded(
                canvas,
                clean_main_frame,
                main_x,
                main_y,
                main_width,
                main_height,
                max(5, round(14 * (0.38 + 0.62 * main_reveal))),
                opacity=min(1.0, main_reveal * 1.35),
            )
            if main_reveal > 0.22:
                draw_video_frame(
                    canvas,
                    (main_x, main_y, main_x + main_width - 1, main_y + main_height - 1),
                    max(5, round(14 * (0.38 + 0.62 * main_reveal))),
                )

            button_reveal = ease_out_back((time - 0.92) / 0.5)
            click_scale = 0.96 if 2.35 <= time <= 2.58 else 1.0
            button_scale = (0.82 + 0.18 * button_reveal) * click_scale
            button_width = round(260 * button_scale)
            button_height = round(54 * button_scale)
            button_x = (WIDTH - button_width) // 2
            button_y = round(386 + (1 - min(1.0, button_reveal)) * 14 + (54 - button_height) // 2)

            button_layer = canvas.copy()
            if button_reveal > 0:
                draw_pill(
                    button_layer,
                    (button_x - 2, button_y + 5, button_x + button_width + 2, button_y + button_height + 9),
                    (5, 5, 5),
                    13,
                )
                draw_pill(
                    button_layer,
                    (button_x, button_y, button_x + button_width, button_y + button_height),
                    (246, 246, 244),
                    12,
                )

                # Lightning icon used by the system's real generation button.
                cv2.fillPoly(
                    button_layer,
                    [
                        np.array(
                            [
                                [button_x + 38, button_y + 13],
                                [button_x + 29, button_y + 28],
                                [button_x + 37, button_y + 28],
                                [button_x + 33, button_y + 40],
                                [button_x + 46, button_y + 23],
                                [button_x + 38, button_y + 23],
                            ]
                        )
                    ],
                    (8, 8, 8),
                )
                pil_text(
                    button_layer,
                    (button_x + button_width // 2 - 2, button_y + button_height // 2),
                    "Gerar meus clipes",
                    FONT_SYSTEM_BUTTON,
                    (15, 15, 15),
                    anchor="mm",
                )
                arrow_y = button_y + button_height // 2
                arrow_start = button_x + button_width - 40
                arrow_end = button_x + button_width - 27
                cv2.line(button_layer, (arrow_start, arrow_y), (arrow_end, arrow_y), (15, 15, 15), 2, cv2.LINE_AA)
                cv2.line(button_layer, (arrow_end - 4, arrow_y - 4), (arrow_end, arrow_y), (15, 15, 15), 2, cv2.LINE_AA)
                cv2.line(button_layer, (arrow_end - 4, arrow_y + 4), (arrow_end, arrow_y), (15, 15, 15), 2, cv2.LINE_AA)

                button_opacity = min(1.0, max(0.0, button_reveal))
                canvas = cv2.addWeighted(button_layer, button_opacity, canvas, 1 - button_opacity, 0)

            if 1.28 <= time <= 2.85:
                progress = ease_in_out((time - 1.28) / 0.92)
                cursor_x = round(1110 + (button_x + button_width - 27 - 1110) * progress)
                cursor_y = round(485 + (button_y + button_height // 2 - 485) * progress)
                cursor_scale = 0.55 if 2.35 <= time <= 2.58 else 0.62
                draw_hand_cursor(
                    canvas,
                    cursor_x,
                    cursor_y,
                    scale=cursor_scale,
                )

            seed_reveal = ease_in_out((time - 2.42) / 0.24) * (1 - ease_in_out((time - 2.78) / 0.22))
            if seed_reveal > 0:
                seed_width = round(190 * (0.72 + 0.28 * seed_reveal))
                seed_height = round(107 * (0.72 + 0.28 * seed_reveal))
                seed_x = (WIDTH - seed_width) // 2
                seed_y = round(438 + 18 * seed_reveal)
                paste_rounded(
                    canvas,
                    clean_main_frame,
                    seed_x,
                    seed_y,
                    seed_width,
                    seed_height,
                    8,
                    opacity=seed_reveal,
                )

            result_y = 446
            card_width = 140
            card_height = 249
            gap = 38
            start_x = (WIDTH - (card_width * 5 + gap * 4)) // 2
            for index, reader in enumerate(readers[1:]):
                reveal_start = 2.78 + index * 0.14
                clip_frame = reader.read_at(max(0.0, time - reveal_start))
                reveal = ease_out_back((time - reveal_start) / 0.5)
                if reveal <= 0:
                    continue
                reveal_clamped = min(1.0, reveal)
                card_scale = 0.44 + 0.56 * reveal
                shown_width = max(1, round(card_width * card_scale))
                shown_height = max(1, round(card_height * card_scale))
                final_x = start_x + index * (card_width + gap)
                x = round(final_x + (card_width - shown_width) / 2)
                y = round(result_y + (card_height - shown_height) / 2 + (1 - reveal_clamped) * 20)
                draw_video_shadow(
                    canvas,
                    (x, y, x + shown_width - 1, y + shown_height - 1),
                    max(5, round(10 * card_scale)),
                )
                paste_rounded(
                    canvas,
                    clip_frame,
                    x,
                    y,
                    shown_width,
                    shown_height,
                    max(5, round(10 * card_scale)),
                    opacity=reveal_clamped,
                )
                if reveal_clamped < 0.72:
                    continue
                x = final_x
                y = result_y
                draw_video_frame(
                    canvas,
                    (x, y, x + card_width - 1, y + card_height - 1),
                    10,
                )
                draw_pill(canvas, (x + 6, y + 6, x + 38, y + 25), (14, 14, 14), 5)
                pil_text(canvas, (x + 22, y + 16), str(97 - index), FONT_BADGE, (255, 255, 255), anchor="mm")

            if time >= 7.35:
                fade = ease_in_out((time - 7.35) / 0.65)
                black_background = np.full_like(canvas, (3, 3, 3))
                canvas = (canvas * (1 - fade) + black_background * fade).astype(np.uint8)

            writer.write(canvas)
    finally:
        writer.release()
        for reader in readers:
            reader.release()

    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(RAW_OUTPUT),
            "-c:v",
            "libx264",
            "-preset",
            "slow",
            "-crf",
            "10",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(OUTPUT),
        ],
        check=True,
    )
    RAW_OUTPUT.unlink(missing_ok=True)
    print(f"Animacao criada: {OUTPUT} ({OUTPUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    render()
