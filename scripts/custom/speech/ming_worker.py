from __future__ import annotations

import argparse
import json
import sys
import traceback
from pathlib import Path


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def load_presets(path: Path) -> dict[str, dict]:
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    base = path.parent
    presets: dict[str, dict] = {}
    for name, entry in data.items():
        audio = Path(entry["audio"])
        if not audio.is_absolute():
            audio = base / audio
        presets[name.lower()] = {
            "audio": str(audio),
            "text": entry.get("text", ""),
        }
    return presets


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--presets", required=True)
    parser.add_argument("--device", default="cuda:0")
    args = parser.parse_args()

    try:
        import torch
        from ming_tts import MingTTS

        presets = load_presets(Path(args.presets))
        model = MingTTS(
            args.model,
            device=args.device,
            text_normalization=False,
        )
        emit({"ready": True, "sample_rate": model.sample_rate, "voices": sorted(presets)})
    except Exception as exc:
        emit({"ready": False, "error": f"{type(exc).__name__}: {exc}"})
        traceback.print_exc(file=sys.stderr)
        return 1

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request: dict = {}
        try:
            request = json.loads(line)
            voice = str(request.get("voice", "db30")).lower()
            preset = presets.get(voice) or presets.get("db30")
            if preset is None:
                raise ValueError(f"unknown Ming voice: {voice}")
            output = request["output"]
            model.synthesize(
                task="TTS",
                text=request["text"],
                language_id=request.get("language", "English"),
                prompt_wav_path=preset["audio"],
                prompt_text=preset["text"],
                use_spk_emb=True,
                output_path=output,
            )
            emit({"id": request.get("id"), "ok": True, "output": output})
        except Exception as exc:
            emit(
                {
                    "id": (request.get("id") if isinstance(request, dict) else None),
                    "ok": False,
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )
            traceback.print_exc(file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
