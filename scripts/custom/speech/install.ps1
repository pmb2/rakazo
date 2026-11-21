param(
    [switch]$WithMing,
    [switch]$SkipModels
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$speechRoot = Join-Path $env:USERPROFILE "speech"
$mingRoot = Join-Path $speechRoot "ming"
$mingRepo = Join-Path $mingRoot "Ming-3.0-tts"
$mingVenv = Join-Path $mingRoot ".venv"

function Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }

Step "Checking Python"
python --version
if ($LASTEXITCODE -ne 0) { throw "python is not on PATH" }

Step "Checking CUDA build of PyTorch"
$cuda = python -c "import torch; print(torch.cuda.is_available())" 2>$null
if ($cuda -ne "True") {
    Write-Host "Installing CUDA 12.8 PyTorch"
    python -m pip install --upgrade "torch==2.8.0+cu128" "torchaudio==2.8.0+cu128" --index-url https://download.pytorch.org/whl/cu128
}
python -c "import torch; print('torch', torch.__version__, 'cuda', torch.cuda.is_available())"

Step "Installing gateway dependencies"
python -m pip install --upgrade fastapi "uvicorn[standard]" python-multipart numpy soundfile kokoro faster-whisper librosa
python -m pip install --upgrade qwen-asr==0.0.6 --no-deps

Step "Patching qwen-asr to load nagisa lazily"
$patch = @'
import pathlib, sys
import qwen_asr, pathlib
p = pathlib.Path(qwen_asr.__file__).parent / "inference" / "qwen3_forced_aligner.py"
text = p.read_text(encoding="utf-8")
if "\nimport nagisa\n" in text:
    text = text.replace("\nimport nagisa\n", "\n", 1)
    text = text.replace("        words = nagisa.tagging(text).words", "        import nagisa\n        words = nagisa.tagging(text).words", 1)
    p.write_text(text, encoding="utf-8")
    print("patched", p)
else:
    print("already patched", p)
'@
$patch | python -

if (-not $SkipModels) {
    Step "Prefetching Kokoro, Whisper, and Qwen3-ASR"
    python -c "from kokoro import KPipeline; KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M'); print('kokoro ok')"
    python -c "from faster_whisper import WhisperModel; WhisperModel('large-v3-turbo', device='cpu', compute_type='int8'); print('whisper ok')"
    python -c "from huggingface_hub import snapshot_download; print(snapshot_download('Qwen/Qwen3-ASR-1.7B'))"
}

if ($WithMing) {
    Step "Installing Ming-3.0-tts in an isolated venv"
    New-Item -ItemType Directory -Force -Path $mingRoot | Out-Null
    if (-not (Test-Path $mingRepo)) {
        git clone --depth 1 https://github.com/inclusionAI/Ming-3.0-tts $mingRepo
    }
    if (-not (Test-Path $mingVenv)) {
        uv venv $mingVenv --python 3.11
    }
    $mingPython = Join-Path $mingVenv "Scripts\python.exe"
    & $mingPython -m pip install --upgrade pip
    & $mingPython -m pip install "torch==2.6.0" "torchaudio==2.6.0" --index-url https://download.pytorch.org/whl/cu124
    & $mingPython -m pip install -r (Join-Path $mingRepo "requirements.txt")
    if (-not $SkipModels) {
        & $mingPython -c "from huggingface_hub import snapshot_download; print(snapshot_download('inclusionAI/Ming-3.0-tts-0.5b'))"
    }
}

Step "Preparing speech environment"
$envFile = Join-Path $root "speech.env"
if (-not (Test-Path $envFile)) {
    $key = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
    @(
        "SPEECH_HOST=0.0.0.0",
        "SPEECH_PORT=8100",
        "SPEECH_API_KEY=$key",
        "SPEECH_IDLE_TTL=600",
        "SPEECH_DEVICE=cuda",
        "SPEECH_MING_PYTHON=$mingVenv\Scripts\python.exe",
        "SPEECH_MING_PRESETS=$mingRoot\Ming-3.0-tts\data\voice_presets\voice_prompts.json"
    ) | Set-Content -Path $envFile -Encoding utf8
    Write-Host "Wrote $envFile"
}

Write-Host "`nDone. Start with: pwsh -File $root\run.ps1" -ForegroundColor Green
