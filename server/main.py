from __future__ import annotations

import asyncio
import contextlib
import json
import tempfile
from pathlib import Path
from typing import Annotated, Dict, Union
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Path as ApiPath, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from . import config_store
from .executor import stream_action, stream_service_shell, stream_vm_shell
from .models import (
    ConfigSummary,
    RemoteFileContent,
    RemoteFileDiffContentRequest,
    RemoteFileDiffRequest,
    RemoteFileDiffResult,
    RemoteFileReadRequest,
    RemoteFileSaveRequest,
    RemoteFileSaveResult,
    SftpDownloadRequest,
    SftpEntry,
    SftpListRequest,
    SftpRenameRequest,
    SiteConfig,
)
from .remote_files import diff_remote_text_files, diff_remote_text_with_content, read_remote_text_file, save_remote_text_file
from .sftp import list_remote_path, open_remote_file_download, rename_remote_path, upload_remote_file
from .sftp_pool import close_sftp_pool


ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"

app = FastAPI(title="Ops Tool")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Content-Length"],
)

app.mount(
    "/assets",
    StaticFiles(directory=DIST_DIR / "assets", check_dir=False),
    name="assets",
)


async def _send_ws_error(websocket: WebSocket, message: str) -> None:
    with contextlib.suppress(RuntimeError, WebSocketDisconnect):
        await websocket.send_json({"type": "error", "message": message})


@app.on_event("startup")
def startup() -> None:
    config_store.ensure_config_dir()


@app.on_event("shutdown")
def shutdown() -> None:
    close_sftp_pool()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/configs", response_model=list[ConfigSummary])
def list_configs() -> list[ConfigSummary]:
    return config_store.list_configs()


@app.get("/api/configs/{site}", response_model=SiteConfig)
def get_config(site: Annotated[str, ApiPath(min_length=1)]) -> SiteConfig:
    try:
        return config_store.load_config(site)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.put("/api/configs/{site}", response_model=SiteConfig)
def put_config(site: Annotated[str, ApiPath(min_length=1)], config: SiteConfig) -> SiteConfig:
    if site != config.site:
        raise HTTPException(status_code=400, detail="path site must match config.site")
    try:
        return config_store.save_config(config)
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/configs", response_model=SiteConfig)
def create_config(config: SiteConfig) -> SiteConfig:
    try:
        return config_store.save_config(config)
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/configs/{site}")
def delete_config(site: Annotated[str, ApiPath(min_length=1)]) -> dict[str, str]:
    try:
        config_store.delete_config(site)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"status": "deleted"}


@app.post("/api/sftp/list", response_model=list[SftpEntry])
async def sftp_list(request: SftpListRequest) -> list[SftpEntry]:
    try:
        return await asyncio.to_thread(list_remote_path, request.site, request.vm, request.path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/sftp/download")
def sftp_download(request: SftpDownloadRequest) -> StreamingResponse:
    try:
        filename, size, chunks = open_remote_file_download(
            request.site,
            request.vm,
            request.remote_path,
            request.local_name,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
        "Content-Length": str(size),
    }
    return StreamingResponse(chunks, media_type="application/octet-stream", headers=headers)


@app.post("/api/sftp/upload")
async def sftp_upload(
    request: Request,
    site: Annotated[str, Query(min_length=1)],
    vm: Annotated[str, Query(min_length=1)],
    remote_dir: Annotated[str, Query(min_length=1)],
    filename: Annotated[str, Query(min_length=1)],
) -> Dict[str, Union[int, str]]:
    source = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        async for chunk in request.stream():
            source.write(chunk)
        source.seek(0)
        remote_path, size = await asyncio.to_thread(upload_remote_file, site, vm, remote_dir, filename, source)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    finally:
        source.close()

    return {"remote_path": remote_path, "size": size}


@app.post("/api/sftp/rename")
def sftp_rename(request: SftpRenameRequest) -> dict[str, str]:
    try:
        new_path = rename_remote_path(request.site, request.vm, request.remote_path, request.new_name)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": new_path}


@app.post("/api/remote-file/read", response_model=RemoteFileContent)
async def remote_file_read(request: RemoteFileReadRequest) -> RemoteFileContent:
    try:
        path, content, size, modified_at = await asyncio.to_thread(
            read_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileContent(path=path, content=content, size=size, modified_at=modified_at)


@app.post("/api/remote-file/save", response_model=RemoteFileSaveResult)
async def remote_file_save(request: RemoteFileSaveRequest) -> RemoteFileSaveResult:
    try:
        path, backup_path, size = await asyncio.to_thread(
            save_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.content,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileSaveResult(path=path, backup_path=backup_path, size=size)


@app.post("/api/remote-file/diff", response_model=RemoteFileDiffResult)
async def remote_file_diff(request: RemoteFileDiffRequest) -> RemoteFileDiffResult:
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_files,
            request.site,
            request.vm,
            request.left_path,
            request.right_path,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)


@app.post("/api/remote-file/diff-content", response_model=RemoteFileDiffResult)
async def remote_file_diff_content(request: RemoteFileDiffContentRequest) -> RemoteFileDiffResult:
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_with_content,
            request.site,
            request.vm,
            request.left_path,
            request.right_label,
            request.content,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)


@app.websocket("/ws/execute/{site}/{vm}/{service}/{action}")
async def execute_ws(websocket: WebSocket, site: str, vm: str, service: str, action: str) -> None:
    await websocket.accept()
    try:
        raw_variables = websocket.query_params.get("variables", "{}")
        variables = json.loads(raw_variables)
        if not isinstance(variables, dict):
            variables = {}
        await stream_action(websocket, site, vm, service, action, {str(k): str(v) for k, v in variables.items()})
    except WebSocketDisconnect:
        return
    except json.JSONDecodeError as exc:
        await _send_ws_error(websocket, f"Invalid variables JSON: {exc}")
    except (FileNotFoundError, KeyError) as exc:
        await _send_ws_error(websocket, str(exc))
    except Exception as exc:
        await _send_ws_error(websocket, str(exc))
    finally:
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.websocket("/ws/shell/{site}/{vm}/{service}")
async def shell_ws(websocket: WebSocket, site: str, vm: str, service: str) -> None:
    await websocket.accept()
    try:
        await stream_service_shell(websocket, site, vm, service)
    except WebSocketDisconnect:
        return
    except (FileNotFoundError, KeyError) as exc:
        await _send_ws_error(websocket, str(exc))
    except Exception as exc:
        await _send_ws_error(websocket, str(exc))
    finally:
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.websocket("/ws/shell/{site}/{vm}")
async def vm_shell_ws(websocket: WebSocket, site: str, vm: str) -> None:
    await websocket.accept()
    try:
        await stream_vm_shell(websocket, site, vm)
    except WebSocketDisconnect:
        return
    except (FileNotFoundError, KeyError) as exc:
        await _send_ws_error(websocket, str(exc))
    except Exception as exc:
        await _send_ws_error(websocket, str(exc))
    finally:
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.get("/", include_in_schema=False)
def index():
    index_path = DIST_DIR / "index.html"
    if index_path.exists():
        return FileResponse(index_path)
    return HTMLResponse(
        """
        <h1>Ops Tool</h1>
        <p>Frontend assets are missing. Run <code>npm install</code> and
        <code>npm run build:web</code>, then restart <code>python3 run.py</code>.</p>
        """,
        status_code=503,
    )


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str):
    if full_path.startswith(("api/", "ws/")):
        raise HTTPException(status_code=404, detail="not found")
    return index()
