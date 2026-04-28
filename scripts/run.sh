#!/usr/bin/env bash
# 定时任务包装脚本：被 crontab 调用，负责 cd 到项目根、激活虚拟环境、重定向日志。
#
# 用法（不要直接执行 main.py 给 cron，因为 cron 的环境与登录 shell 不同，
# 不会自动加载 .venv，也没有合理的 cwd）。

set -euo pipefail

# 解析项目根目录（无论从哪里调用都能正确定位）
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"

# 准备日志目录
LOG_DIR="$PROJECT_DIR/logs"
mkdir -p "$LOG_DIR"

TS="$(date +%Y%m%d_%H%M%S)"
LOG_FILE="$LOG_DIR/run_${TS}.log"

# 选择 Python 解释器：优先使用项目内 .venv
if [[ -x "$PROJECT_DIR/.venv/bin/python" ]]; then
  PYTHON_BIN="$PROJECT_DIR/.venv/bin/python"
else
  # 兜底使用 PATH 中的 python3（cron 默认 PATH 较精简，建议在 crontab 里 export PATH）
  PYTHON_BIN="$(command -v python3 || command -v python)"
fi

{
  echo "==== $(date '+%Y-%m-%d %H:%M:%S') start ===="
  echo "PROJECT_DIR=$PROJECT_DIR"
  echo "PYTHON_BIN=$PYTHON_BIN"
  "$PYTHON_BIN" "$PROJECT_DIR/src/main.py"
  echo "==== $(date '+%Y-%m-%d %H:%M:%S') done ===="
} >> "$LOG_FILE" 2>&1
