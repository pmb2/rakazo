from __future__ import annotations

import gc
import json
import logging
import os
import queue
import re
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
import torch
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parents[3]
LOG = logging.getLogger("speech-gateway")

HOST = os.getenv("SPEECH_HOST", "0.0.0.0")
PORT = int(os.getenv("SPEECH_PORT", "8100"))
API_KEY = os.getenv("SPEECH_API_KEY", "").strip()
IDLE_TTL = int(os.getenv("SPEECH_IDLE_TTL", "600"))
DEVICE = os.getenv("SPEECH_DEVICE", "cuda")
FFMPEG = os.getenv("SPEECH_FFMPEG", "ffmpeg")

QWEN_MODEL = os.getenv("SPEECH_QWEN_MODEL", "Qwen/Qwen3-ASR-1.7B")
WHISPER_MODEL = os.getenv("SPEECH_WHISPER_MODEL", "large-v3-turbo")
KOKORO_REPO = os.getenv("SPEECH_KOKORO_REPO", "hexgrad/Kokoro-82M")
MING_MODEL = os.getenv("SPEECH_MING_MODEL", "inclusionAI/Ming-3.0-tts-0.5b")
MING_PYTHON = os.getenv("SPEECH_MING_PYTHON", "")
MING_WORKER = str(Path(__file__).with_name("ming_worker.py"))
MING_PRESETS = os.getenv("SPEECH_MING_PRESETS", "")
QWEN_FALLBACK = os.getenv("SPEECH_QWEN_FALLBACK", "1") == "1"
QWEN_ENABLED = os.getenv("SPEECH_QWEN_ENABLED", "auto")

KOKORO_VOICE = re.compile(r"^([abefhijpz])[fm]_[a-z]+$")
QWEN_LANGUAGES = {
    "en": "English",
    "zh": "Chinese",
    "yue": "Cantonese",
    "ja": "Japanese",
    "ko": "Korean",
    "de": "German",
    "fr": "French",
    "es": "Spanish",
    "ru": "Russian",
    "ar": "Arabic",
    "it": "Italian",
    "pt": "Portuguese",
    "id": "Indonesian",
    "th": "Thai",
    "vi": "Vietnamese",
    "tr": "Turkish",
    "hi": "Hindi",
    "ms": "Malay",
    "nl": "Dutch",
    "sv": "Swedish",
    "da": "Danish",
    "fi": "Finnish",
    "pl": "Polish",
    "cs": "Czech",
    "el": "Greek",
    "hu": "Hungarian",
    "ro": "Romanian",
    "uk": "Ukrainian",
}
MING_LANGUAGES = {
    "en": "English",
    "zh": "Chinese",
    "de": "German",
    "es": "Spanish",
    "fr": "French",
    "ko": "Korean",
    "ja": "Japanese",
}
MING_VOICES = [
    {"id": "ming:db30", "name": "Ming DB30"},
    {"id": "ming:lingguang", "name": "Ming Lingguang"},
]
KOKORO_VOICES = [
    "af_heart",
    "af_bella",
    "af_nicole",
    "af_aoede",
    "af_kore",
    "af_sarah",
    "af_sky",
    "am_michael",
    "am_fenrir",
    "am_puck",
    "bf_emma",
    "bf_isabella",
    "bm_george",
    "bm_fable",
    "ef_dora",
    "em_alex",
    "ff_siwis",
    "hf_alpha",
    "hm_omega",
    "if_sara",
    "im_nicola",
    "jf_alpha",
    "jm_kumo",
    "pf_dora",
    "pm_alex",
    "zf_xiaobei",
    "zm_yunjian",
]


def free_memory() -> None:
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


class Slot:
    def __init__(self, name: str, loader, unloader=None):
        self.name = name
        self.loader = loader
        self.unloader = unloader
        self.instance = None
        self.last_used = 0.0
        self.loaded_at = 0.0
        self.error: str | None = None
        self._load_lock = threading.Lock()

    def get(self):
        with self._load_lock:
            if self.instance is None:
                started = time.time()
                LOG.info("loading %s", self.name)
                self.instance = self.loader()
                self.loaded_at = time.time()
                self.error = None
                LOG.info("loaded %s in %.1fs", self.name, self.loaded_at - started)
            self.last_used = time.monotonic()
            return self.instance

    def release(self) -> bool:
        with self._load_lock:
            if self.instance is None:
                return False
            LOG.info("unloading %s", self.name)
            try:
                if self.unloader is not None:
                    self.unloader(self.instance)
            finally:
                self.instance = None
                self.error = None
                free_memory()
            return True

    def sweep(self) -> None:
        if self.instance is None:
            return
        if time.monotonic() - self.last_used > IDLE_TTL:
            self.release()

    def status(self) -> dict[str, Any]:
        return {
            "loaded": self.instance is not None,
            "loaded_at": self.loaded_at or None,
            "idle_seconds": round(time.monotonic() - self.last_used, 1)
            if self.instance is not None
            else None,
            "error": self.error,
        }


def cuda_available() -> bool:
    return DEVICE.startswith("cuda") and torch.cuda.is_available()


def qwen_enabled() -> bool:
    if QWEN_ENABLED == "1":
        return True
    if QWEN_ENABLED == "0":
        return False
    return cuda_available()


def qwen_loader():
    from qwen_asr import Qwen3ASRModel

    kwargs: dict[str, Any] = {}
    if cuda_available():
        kwargs["device_map"] = "cuda:0"
        kwargs["dtype"] = torch.bfloat16
    else:
        kwargs["dtype"] = torch.float32
    try:
        return Qwen3ASRModel.from_pretrained(QWEN_MODEL, **kwargs)
    except TypeError:
        if "dtype" in kwargs:
            kwargs["torch_dtype"] = kwargs.pop("dtype")
        return Qwen3ASRModel.from_pretrained(QWEN_MODEL, **kwargs)


def whisper_loader():
    from faster_whisper import WhisperModel

    return WhisperModel(
        WHISPER_MODEL,
        device="cuda" if cuda_available() else "cpu",
        compute_type="float16" if cuda_available() else "int8",
    )


def unload_whisper(_model) -> None:
    del _model


QWEN = Slot("qwen3-asr", qwen_loader)
WHISPER = Slot("faster-whisper", whisper_loader, unload_whisper)
KOKORO: dict[str, Any] = {}
KOKORO_LOCK = threading.Lock()


def kokoro_pipeline(lang: str):
    with KOKORO_LOCK:
        pipeline = KOKORO.get(lang)
        if pipeline is None:
            from kokoro import KPipeline

            LOG.info("loading kokoro lang=%s", lang)
            pipeline = KPipeline(lang_code=lang, repo_id=KOKORO_REPO)
            KOKORO[lang] = pipeline
        return pipeline


def kokoro_lang(voice: str, requested: str | None) -> str:
    if requested and len(requested) == 1:
        return requested
    match = KOKORO_VOICE.match(voice)
    return match.group(1) if match else "a"


def kokoro_speak(text: str, voice: str, speed: float, requested_lang: str | None):
    lang = kokoro_lang(voice, requested_lang)
    pipeline = kokoro_pipeline(lang)
    chunks: list[np.ndarray] = []
    for _gs, _ps, audio in pipeline(text, voice=voice, speed=speed):
        if hasattr(audio, "detach"):
            audio = audio.detach().cpu().numpy()
        chunks.append(np.asarray(audio, dtype=np.float32).reshape(-1))
    if not chunks:
        raise RuntimeError("Kokoro produced no audio")
    return np.concatenate(chunks), 24000


class MingWorker:
    def __init__(self):
        self.proc: subprocess.Popen[str] | None = None
        self.lines: queue.Queue[str] = queue.Queue()
        self.lock = threading.Lock()
        self.last_used = 0.0
        self.next_id = 0

    def _drain(self, proc: subprocess.Popen[str]) -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            self.lines.put(line)

    def _drain_err(self, proc: subprocess.Popen[str]) -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            LOG.info("ming: %s", line.rstrip())

    def _read(self, timeout: float) -> str:
        try:
            return self.lines.get(timeout=timeout)
        except queue.Empty as exc:
            raise TimeoutError("Ming worker did not answer in time") from exc

    def ensure(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            return
        python = Path(MING_PYTHON)
        if not python.exists():
            raise RuntimeError(
                f"Ming venv missing at {python}. Run scripts/custom/speech/install.ps1 -WithMing."
            )
        LOG.info("starting Ming worker")
        self.proc = subprocess.Popen(
            [
                str(python),
                MING_WORKER,
                "--model",
                MING_MODEL,
                "--presets",
                MING_PRESETS,
                "--device",
                "cuda:0" if cuda_available() else "cpu",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        threading.Thread(target=self._drain, args=(self.proc,), daemon=True).start()
        threading.Thread(target=self._drain_err, args=(self.proc,), daemon=True).start()
        hello = json.loads(self._read(900))
        if not hello.get("ready"):
            raise RuntimeError(hello.get("error", "Ming worker failed to start"))
        LOG.info("Ming worker ready")

    def request(self, payload: dict[str, Any]) -> Path:
        with self.lock:
            self.ensure()
            assert self.proc is not None and self.proc.stdin is not None
            self.next_id += 1
            payload = {**payload, "id": self.next_id}
            self.proc.stdin.write(json.dumps(payload) + "\n")
            self.proc.stdin.flush()
            reply = json.loads(self._read(900))
            self.last_used = time.monotonic()
            if not reply.get("ok"):
                raise RuntimeError(reply.get("error", "Ming synthesis failed"))
            return Path(reply["output"])

    def release(self) -> bool:
        with self.lock:
            proc, self.proc = self.proc, None
        if proc is None:
            return False
        LOG.info("stopping Ming worker")
        proc.terminate()
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
        free_memory()
        return True

    def sweep(self) -> None:
        if self.proc is not None and time.monotonic() - self.last_used > IDLE_TTL:
            self.release()

    def status(self) -> dict[str, Any]:
        alive = self.proc is not None and self.proc.poll() is None
        return {
            "loaded": alive,
            "idle_seconds": round(time.monotonic() - self.last_used, 1) if alive else None,
        }


MING = MingWorker()


def convert_to_wav(src: Path, dst: Path, sample_rate: int = 16000) -> None:
    # If already WAV, check if it matches required format; if so, just copy
    if src.suffix.lower() == ".wav":
        try:
            import wave
            with wave.open(str(src), "rb") as wf:
                if wf.getframerate() == sample_rate and wf.getnchannels() == 1 and wf.getsampwidth() == 2:
                    import shutil
                    shutil.copy2(src, dst)
                    return
        except Exception:
            pass  # fall through to ffmpeg conversion
    result = subprocess.run(
        [
            FFMPEG,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(src),
            "-ar",
            str(sample_rate),
            "-ac",
            "1",
            str(dst),
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "ffmpeg failed to decode audio")


def wav_to_mp3(wav: Path, mp3: Path) -> None:
    result = subprocess.run(
        [
            FFMPEG,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(wav),
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "128k",
            str(mp3),
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "ffmpeg failed to encode mp3")


def write_wav(path: Path, audio: np.ndarray, sample_rate: int) -> None:
    sf.write(path, np.clip(audio, -1.0, 1.0), sample_rate)


def qwen_transcribe(wav: Path, language: str | None) -> str:
    model = QWEN.get()
    language_name = QWEN_LANGUAGES.get((language or "").lower())
    results = model.transcribe(audio=str(wav), language=language_name)
    if not results:
        return ""
    return (results[0].text or "").strip()


def whisper_transcribe(wav: Path, language: str | None) -> str:
    model = WHISPER.get()
    code = (language or "").lower() or None
    segments, _info = model.transcribe(
        str(wav),
        language=code,
        beam_size=5,
        vad_filter=True,
    )
    return "".join(segment.text for segment in segments).strip()


def transcribe(wav: Path, model_name: str, language: str | None) -> tuple[str, str]:
    name = model_name.lower()
    if "whisper" in name or not qwen_enabled():
        return whisper_transcribe(wav, language), "faster-whisper-large-v3-turbo"
    try:
        return qwen_transcribe(wav, language), "qwen3-asr-1.7b"
    except Exception as exc:
        QWEN.error = str(exc)
        if not QWEN_FALLBACK:
            raise
        LOG.warning("Qwen ASR failed, falling back to faster-whisper: %s", exc)
        return whisper_transcribe(wav, language), "faster-whisper-large-v3-turbo"


def ming_speak(text: str, voice: str, language: str | None, speed: float) -> Path:
    preset = voice.split(":", 1)[1] if ":" in voice else "db30"
    out = Path(tempfile.mkstemp(suffix=".wav", prefix="ming-")[1])
    payload = {
        "text": text,
        "voice": preset,
        "language": MING_LANGUAGES.get((language or "en").lower(), "English"),
        "speed": speed,
        "output": str(out),
    }
    return MING.request(payload)


class SpeechRequest(BaseModel):
    model: str = "kokoro"
    input: str = Field(min_length=1, max_length=6000)
    voice: str = "af_heart"
    response_format: str = "mp3"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    lang_code: str | None = None
    language: str | None = None


def require_key(
    authorization: str | None = Header(default=None),
    x_api_key: str | None = Header(default=None),
) -> None:
    if not API_KEY:
        return
    token = x_api_key or ""
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    if token != API_KEY:
        raise HTTPException(status_code=401, detail="invalid speech API key")


app = FastAPI(title="G-BOT speech gateway", version="1.0.0")
AUTH = [Depends(require_key)]


def sweeper() -> None:
    while True:
        time.sleep(30)
        try:
            QWEN.sweep()
            WHISPER.sweep()
            MING.sweep()
            if KOKORO and time.monotonic() - getattr(app.state, "kokoro_used", 0) > IDLE_TTL:
                with KOKORO_LOCK:
                    KOKORO.clear()
                free_memory()
        except Exception:
            LOG.exception("sweeper failed")


@app.on_event("startup")
def startup() -> None:
    app.state.kokoro_used = time.monotonic()
    threading.Thread(target=sweeper, daemon=True).start()


@app.get("/healthz")
def health() -> dict[str, Any]:
    gpu = None
    if torch.cuda.is_available():
        free, total = torch.cuda.mem_get_info()
        gpu = {
            "name": torch.cuda.get_device_name(0),
            "free_mb": round(free / 1048576),
            "total_mb": round(total / 1048576),
        }
    return {
        "ok": True,
        "device": DEVICE,
        "cuda": cuda_available(),
        "gpu": gpu,
        "idle_ttl": IDLE_TTL,
        "models": {
            "qwen3-asr": QWEN.status(),
            "faster-whisper": WHISPER.status(),
            "kokoro": {"loaded": bool(KOKORO)},
            "ming": MING.status(),
        },
    }


@app.get("/v1/models", dependencies=AUTH)
def models() -> dict[str, Any]:
    data = [
        {"id": "qwen3-asr-1.7b", "object": "model", "owned_by": "local"},
        {"id": "faster-whisper-large-v3-turbo", "object": "model", "owned_by": "local"},
        {"id": "kokoro", "object": "model", "owned_by": "local"},
        {"id": "ming-3.0-tts-0.5b", "object": "model", "owned_by": "local"},
    ]
    return {"object": "list", "data": data}


@app.get("/v1/audio/voices", dependencies=AUTH)
def voices(model: str = "kokoro") -> dict[str, Any]:
    if "ming" in model.lower():
        return {"voices": MING_VOICES}
    return {"voices": [{"id": voice, "name": voice} for voice in KOKORO_VOICES]}


@app.post("/v1/audio/speech", dependencies=AUTH)
def speech(request: SpeechRequest) -> Response:
    text = request.input.strip()
    if not text:
        raise HTTPException(status_code=400, detail="input is empty")
    if "ming" in request.model.lower() or request.voice.startswith("ming:"):
        wav = ming_speak(text, request.voice, request.language, request.speed)
        mp3 = wav.with_suffix(".mp3")
        try:
            wav_to_mp3(wav, mp3)
            body = mp3.read_bytes()
        finally:
            wav.unlink(missing_ok=True)
            mp3.unlink(missing_ok=True)
        return Response(content=body, media_type="audio/mpeg")
    app.state.kokoro_used = time.monotonic()
    audio, sample_rate = kokoro_speak(
        text, request.voice, request.speed, request.lang_code or request.language
    )
    with tempfile.TemporaryDirectory(prefix="kokoro-") as tmp:
        wav = Path(tmp) / "out.wav"
        mp3 = Path(tmp) / "out.mp3"
        write_wav(wav, audio, sample_rate)
        if request.response_format.lower() == "wav":
            return Response(content=wav.read_bytes(), media_type="audio/wav")
        wav_to_mp3(wav, mp3)
        return Response(content=mp3.read_bytes(), media_type="audio/mpeg")


@app.post("/v1/audio/transcriptions", dependencies=AUTH)
async def transcriptions(
    file: UploadFile = File(...),
    model: str = Form("qwen3-asr-1.7b"),
    language: str | None = Form(default=None),
    response_format: str = Form(default="json"),
) -> dict[str, Any]:
    suffix = Path(file.filename or "audio.webm").suffix or ".webm"
    with tempfile.TemporaryDirectory(prefix="stt-") as tmp:
        raw = Path(tmp) / f"input{suffix}"
        wav = Path(tmp) / "input.wav"
        raw.write_bytes(await file.read())
        if raw.stat().st_size == 0:
            raise HTTPException(status_code=400, detail="empty audio upload")
        convert_to_wav(raw, wav)
        text, used = transcribe(wav, model, language)
    return {"text": text, "model": used}


@app.post("/admin/unload", dependencies=AUTH)
def unload() -> dict[str, Any]:
    QWEN.release()
    WHISPER.release()
    MING.release()
    with KOKORO_LOCK:
        KOKORO.clear()
    free_memory()
    return {"ok": True}


def main() -> None:
    import uvicorn

    logging.basicConfig(
        level=os.getenv("SPEECH_LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")


if __name__ == "__main__":
    main()
