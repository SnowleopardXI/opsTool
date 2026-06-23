"""
# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.

Miku Guardian in VsCode
              39       39
             ┏┓       ┏┓
            ┏┛┻━━━━━━━┛┻┓
        ♪━━━┫   ◕   ◕   ┣━━━♪
            ┃     ▽     ┃
            ┃  ネギ ミク ┃
            ┗━┓       ┏━┛
              ┃       ┗━━━━━┓
              ┃  Sing Code  ┣━┓
              ┃  Kill BUGs  ┏━┛
              ┃  Build OK   ┃
              ┗┓┓┏━━━━━━━┳┓┏┛
               ┃┫┫       ┃┫┫
               ┗┻┛       ┗┻┛

        ♪ Miku Miku ni shite ageru ♪
"""
from __future__ import annotations

import argparse
import os

import uvicorn


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Ops Tool.")
    parser.add_argument(
        "--dev",
        action="store_true",
        help="Enable full configuration editing, SSH shell, file management, and debug tools.",
    )
    args = parser.parse_args()
    mode = "dev" if args.dev else "standard"
    os.environ["MAINTAIN_TOOL_DEV_MODE"] = "1" if args.dev else "0"
    print(f"Ops Tool starting in {mode} mode. View or switch mode in Swagger: http://127.0.0.1:8000/swagger", flush=True)

    uvicorn.run(
        "server.main:app",
        host="127.0.0.1",
        port=8000,
        reload=False,
    )
