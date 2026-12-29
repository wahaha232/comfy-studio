#!/usr/bin/env bash
# 在 CI 啟動真實 ComfyUI（CPU 模式），log 在 $RUNNER_TEMP/comfy.log
set -euo pipefail
git clone -q --depth 1 https://github.com/comfyanonymous/ComfyUI "$RUNNER_TEMP/ComfyUI"
cd "$RUNNER_TEMP/ComfyUI"
git log -1 --format='ComfyUI %h %ad'
pip install -q torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cpu
pip install -q -r requirements.txt
nohup python main.py --cpu --listen 127.0.0.1 --port 8188 > "$RUNNER_TEMP/comfy.log" 2>&1 &
timeout 180 bash -c 'until curl -sf http://127.0.0.1:8188/system_stats >/dev/null; do sleep 1; done' \
  || { tail -50 "$RUNNER_TEMP/comfy.log"; exit 1; }
