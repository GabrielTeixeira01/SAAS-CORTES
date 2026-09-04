"""Local faster-whisper bridge for the Node.js video worker.

The process accepts one JSON request on stdin and emits one JSON object per
line on stdout. Loading the model once per job keeps chunk transcription local
without loading it once for every audio file.
"""

from __future__ import annotations

import json
import sys
from typing import Any

import ctranslate2
from faster_whisper import WhisperModel


def emit(payload: dict[str, Any]) -> None:
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(encoded + b"\n")
    sys.stdout.buffer.flush()


def resolve_runtime(device: str, compute_type: str) -> tuple[str, str]:
    resolved_device = device
    if resolved_device == "auto":
        resolved_device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"

    resolved_compute_type = compute_type
    if resolved_compute_type == "auto":
        resolved_compute_type = "float16" if resolved_device == "cuda" else "int8"

    return resolved_device, resolved_compute_type


def word_payload(word: Any) -> dict[str, Any] | None:
    if word.start is None or word.end is None:
        return None
    return {
        "word": word.word,
        "start": float(word.start),
        "end": float(word.end),
    }


def transcribe_chunk(
    model: WhisperModel,
    chunk: dict[str, Any],
    task: str,
    completed_duration: float,
    total_duration: float,
) -> dict[str, Any]:
    segments_iterator, info = model.transcribe(
        chunk["path"],
        task=task,
        word_timestamps=True,
        # Three beams retain good accuracy with less inference work.
        beam_size=3,
        # Skip silence and isolate hypotheses between independent audio chunks.
        vad_filter=True,
        vad_parameters={'min_silence_duration_ms': 500},
        condition_on_previous_text=False,
    )

    segments: list[dict[str, Any]] = []
    words: list[dict[str, Any]] = []
    text_parts: list[str] = []
    last_progress = completed_duration / total_duration

    for segment in segments_iterator:
        segment_words = [
            payload
            for item in (segment.words or [])
            if (payload := word_payload(item)) is not None
        ]
        segment_text = segment.text.strip()
        if segment_text:
            text_parts.append(segment_text)
        words.extend(segment_words)
        segments.append(
            {
                "id": int(segment.id),
                "text": segment.text,
                "start": float(segment.start),
                "end": float(segment.end),
                "words": segment_words,
            }
        )
        progress = min(
            1.0,
            (completed_duration + min(float(segment.end), float(chunk["durationSeconds"])))
            / total_duration,
        )
        if progress - last_progress >= 0.01:
            emit({"type": "progress", "phase": "transcribing", "ratio": progress})
            last_progress = progress

    return {
        "language": "en" if task == "translate" else info.language,
        "duration": float(info.duration),
        "text": " ".join(text_parts),
        "words": words,
        "segments": segments,
    }


def main() -> None:
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    chunks = request.get("chunks")
    if not isinstance(chunks, list) or not chunks:
        raise ValueError("The transcription request must contain at least one audio chunk")

    device, compute_type = resolve_runtime(request["device"], request["computeType"])
    emit({"type": "status", "phase": "loading-model"})
    model = WhisperModel(request["model"], device=device, compute_type=compute_type)
    emit({"type": "status", "phase": "transcribing"})

    task = request.get("task", "transcribe")
    if task not in {"transcribe", "translate"}:
        raise ValueError("The transcription task must be 'transcribe' or 'translate'")
    total_duration = sum(max(float(chunk["durationSeconds"]), 0.001) for chunk in chunks)
    completed_duration = 0.0
    for chunk in chunks:
        response = transcribe_chunk(
            model,
            chunk,
            task,
            completed_duration,
            total_duration,
        )
        completed_duration += max(float(chunk["durationSeconds"]), 0.001)
        emit(
            {
                "type": "progress",
                "phase": "transcribing",
                "ratio": min(1.0, completed_duration / total_duration),
            }
        )
        emit(
            {
                "type": "chunk",
                "offsetSeconds": chunk["offsetSeconds"],
                "response": response,
            }
        )

    emit({"type": "complete", "device": device, "computeType": compute_type})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # The Node wrapper converts this into a PipelineError.
        print(f"{type(error).__name__}: {error}", file=sys.stderr, flush=True)
        raise
