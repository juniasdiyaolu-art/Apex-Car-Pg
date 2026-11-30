"""
LocalDrop — Lightweight Windows 10/11 Local File Transfer Server (FastAPI)
Designed for low-RAM PCs (4GB HP Pavilion): streams uploads & downloads in 64KB chunks
without loading large videos into memory. Works 100% offline over local Wi-Fi or phone hotspot.
"""

import hashlib
import json
import mimetypes
import os
import re
import shutil
import socket
import threading
import time
import uuid
from pathlib import Path
from typing import Dict, List, Optional, Set
from urllib.parse import quote, unquote

from fastapi import FastAPI, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

CHUNK_SIZE = 64 * 1024  # 64 KB streaming chunks for minimal RAM usage
PORT = int(os.environ.get("PORT", "3000"))

DEFAULT_DOWNLOAD_DIR = Path.home() / "Downloads" / "LocalDrop"
DEFAULT_DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

FORBIDDEN_EXTS = {"bat", "cmd", "vbs", "ps1", "scr", "pif", "msi"}
WINDOWS_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}

app = FastAPI(title="LocalDrop Local Server", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Length", "Content-Disposition", "X-File-Size", "X-File-Sha256", "X-Original-Mime-Type"],
)

server_config = {
    "downloadDir": str(DEFAULT_DOWNLOAD_DIR.resolve()),
    "pcName": socket.gethostname() or "Windows-PC",
}

transfers: Dict[str, dict] = {}
ws_clients: Dict[str, dict] = {}
reserved_paths: Set[str] = set()
reservation_lock = threading.Lock()


def sanitize_filename(raw_name: str) -> str:
    base = Path(raw_name.replace("\\", "/")).name or "transferred_file"
    cleaned = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*]', "_", base).lstrip(".").strip()
    if not cleaned:
        cleaned = "transferred_file"
    stem = Path(cleaned).stem
    suffix = Path(cleaned).suffix
    if stem.upper() in WINDOWS_RESERVED:
        stem = f"{stem}_file"
    return f"{stem[:180 - len(suffix)]}{suffix}"


def reserve_unique_destination(directory: Path, filename: str) -> Path:
    resolved_dir = directory.resolve()
    safe = sanitize_filename(filename)
    with reservation_lock:
        existing = {p.name.lower() for p in resolved_dir.iterdir() if p.is_file()}
        for reserved in reserved_paths:
            rp = Path(reserved)
            if str(rp.parent).lower() == str(resolved_dir).lower():
                existing.add(rp.name.lower())

        chosen = safe
        if chosen.lower() in existing:
            stem = Path(safe).stem
            suffix = Path(safe).suffix
            idx = 1
            chosen = f"{stem}_{int(time.time())}{suffix}"
            while idx < 10000:
                candidate = f"{stem} ({idx}){suffix}"
                if candidate.lower() not in existing:
                    chosen = candidate
                    break
                idx += 1

        final_path = (resolved_dir / chosen).resolve()
        reserved_paths.add(str(final_path).lower())
        return final_path


def release_destination_reservation(final_path: Optional[Path]) -> None:
    if not final_path:
        return
    with reservation_lock:
        reserved_paths.discard(str(final_path.resolve()).lower())


def compute_file_sha256_from_disk(file_path: Path) -> str:
    digest = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def normalize_sha256(value: Optional[str]) -> tuple[Optional[str], bool]:
    if not value:
        return None, False
    cleaned = value.strip().lower()
    if not cleaned:
        return None, False
    if re.fullmatch(r"[a-f0-9]{64}", cleaned):
        return cleaned, False
    return None, True


def get_lan_ips() -> List[str]:
    ips: List[str] = []
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    if not ips:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("192.168.1.1", 80))
                ip = s.getsockname()[0]
                if not ip.startswith("127."):
                    ips.append(ip)
        except OSError:
            pass
    return ips or ["127.0.0.1"]


async def broadcast(event: str, payload: dict) -> None:
    message = json.dumps({"event": event, "payload": payload})
    stale: List[str] = []
    for cid, client in ws_clients.items():
        try:
            await client["ws"].send_text(message)
        except Exception:
            stale.append(cid)
    for cid in stale:
        ws_clients.pop(cid, None)


@app.get("/api/network")
def network_info(request: Request):
    ips = get_lan_ips()
    primary_ip = ips[0]
    download_path = Path(server_config["downloadDir"])
    download_path.mkdir(parents=True, exist_ok=True)
    usage = shutil.disk_usage(download_path)
    client_ip = request.client.host if request.client else "127.0.0.1"
    return {
        "hostname": server_config["pcName"],
        "primaryIp": primary_ip,
        "addresses": ips,
        "port": PORT,
        "clientIp": client_ip,
        "sameNetwork": client_ip.startswith("127.") or client_ip.rsplit(".", 1)[0] == primary_ip.rsplit(".", 1)[0],
        "downloadDir": server_config["downloadDir"],
        "freeSpaceBytes": usage.free,
    }


@app.get("/api/settings")
def get_settings():
    return server_config


@app.post("/api/settings")
async def update_settings(request: Request):
    body = await request.json()
    new_dir = body.get("downloadDir")
    new_name = body.get("pcName")
    if new_dir:
        candidate = Path(new_dir).resolve()
        lowered = str(candidate).lower()
        if any(lowered.startswith(p) for p in ("c:\\windows", "c:\\program files", "/etc", "/usr", "/bin")):
            raise HTTPException(status_code=400, detail="Cannot save files inside protected system folders.")
        candidate.mkdir(parents=True, exist_ok=True)
        server_config["downloadDir"] = str(candidate)
    if new_name and str(new_name).strip():
        server_config["pcName"] = str(new_name).strip()[:48]
    return server_config


@app.get("/api/transfers")
def list_transfers():
    items = sorted(transfers.values(), key=lambda x: x["startedAt"], reverse=True)
    return {"transfers": items}


@app.post("/api/upload")
async def upload_file(request: Request):
    content_type = (request.headers.get("content-type") or "").lower()
    is_multipart = "multipart/form-data" in content_type

    direction = "pc-to-phone" if request.headers.get("x-transfer-direction") == "pc-to-phone" else "phone-to-pc"
    tid = (request.headers.get("x-transfer-id") or "").strip()[:64] or uuid.uuid4().hex
    raw_size_header = request.headers.get("x-file-size") or ("" if is_multipart else request.headers.get("content-length") or "")
    declared_size: Optional[int] = int(raw_size_header) if raw_size_header.isdigit() else None
    expected_sha256, malformed_sha256 = normalize_sha256(request.headers.get("x-file-sha256"))

    upload_file_obj: Optional[UploadFile] = None
    if is_multipart:
        form = await request.form()
        maybe_file = form.get("file")
        if not isinstance(maybe_file, UploadFile):
            raise HTTPException(status_code=400, detail="No file attached to upload request.")
        upload_file_obj = maybe_file
        raw_name = upload_file_obj.filename or "transferred_file"
        mime_type = upload_file_obj.content_type or "application/octet-stream"
        if form.get("direction") in ("phone-to-pc", "pc-to-phone"):
            direction = str(form.get("direction"))
        if form.get("transferId"):
            tid = str(form.get("transferId")).strip()[:64] or tid
        if form.get("totalSize") and str(form.get("totalSize")).isdigit():
            declared_size = int(str(form.get("totalSize")))
        if form.get("sha256") or form.get("expectedSha256"):
            expected_sha256, malformed_sha256 = normalize_sha256(
                str(form.get("sha256") or form.get("expectedSha256"))
            )
    else:
        raw_header_name = (request.headers.get("x-filename") or "transferred_file").strip()
        raw_name = unquote(raw_header_name) or "transferred_file"
        mime_type = (request.headers.get("x-mime-type") or "application/octet-stream").strip()

    if malformed_sha256:
        raise HTTPException(status_code=422, detail="Transfer integrity error: invalid SHA-256 checksum header.")

    ext = Path(raw_name).suffix.lstrip(".").lower()
    if ext in FORBIDDEN_EXTS:
        raise HTTPException(status_code=400, detail=f"Unsupported file type (.{ext}).")

    download_dir = Path(server_config["downloadDir"]).resolve()
    download_dir.mkdir(parents=True, exist_ok=True)
    free_bytes = shutil.disk_usage(download_dir).free
    if declared_size is not None and declared_size > free_bytes:
        raise HTTPException(status_code=507, detail="Insufficient storage on Windows PC destination drive.")

    final_path = reserve_unique_destination(download_dir, raw_name)
    if not str(final_path).startswith(str(download_dir) + os.sep):
        release_destination_reservation(final_path)
        raise HTTPException(status_code=400, detail="Invalid destination path.")

    temp_path = download_dir / f".localdrop_{uuid.uuid4().hex}.part"
    started = int(time.time() * 1000)
    bytes_written = 0

    record = {
        "id": tid,
        "filename": final_path.name,
        "originalName": raw_name,
        "sizeBytes": declared_size or 0,
        "mimeType": mime_type,
        "direction": direction,
        "status": "transferring",
        "progress": 0,
        "bytesTransferred": 0,
        "speedBps": 0,
        "startedAt": started,
        "expectedSha256": expected_sha256,
        "savedFolder": str(download_dir),
    }
    transfers[tid] = record
    await broadcast("transfer:update", record)

    last_broadcast = started
    try:
        with open(temp_path, "wb", buffering=CHUNK_SIZE) as out:
            if upload_file_obj is not None:
                while True:
                    chunk = await upload_file_obj.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    out.write(chunk)
                    bytes_written += len(chunk)
                    now = int(time.time() * 1000)
                    if now - last_broadcast >= 150:
                        last_broadcast = now
                        total_for_calc = declared_size if declared_size and declared_size > 0 else bytes_written
                        elapsed = max(1, now - started)
                        record.update({
                            "bytesTransferred": bytes_written,
                            "progress": min(99, int((bytes_written * 100) / max(1, total_for_calc))),
                            "speedBps": int((bytes_written / elapsed) * 1000),
                            "deliveryStage": "uploading",
                        })
                        await broadcast("transfer:update", record)
            else:
                async for chunk in request.stream():
                    if not chunk:
                        continue
                    out.write(chunk)
                    bytes_written += len(chunk)
                    now = int(time.time() * 1000)
                    if now - last_broadcast >= 150:
                        last_broadcast = now
                        total_for_calc = declared_size if declared_size and declared_size > 0 else bytes_written
                        elapsed = max(1, now - started)
                        record.update({
                            "bytesTransferred": bytes_written,
                            "progress": min(99, int((bytes_written * 100) / max(1, total_for_calc))),
                            "speedBps": int((bytes_written / elapsed) * 1000),
                            "deliveryStage": "uploading",
                        })
                        await broadcast("transfer:update", record)
            out.flush()
            os.fsync(out.fileno())

        actual_size = temp_path.stat().st_size
        if actual_size != bytes_written or (declared_size is not None and actual_size != declared_size):
            temp_path.unlink(missing_ok=True)
            err = (
                f"Transfer integrity error: received {actual_size} bytes, "
                f"expected {declared_size if declared_size is not None else bytes_written} bytes."
            )
            record.update({"status": "failed", "integrityVerified": False, "errorMessage": err, "completedAt": int(time.time() * 1000)})
            await broadcast("transfer:update", record)
            raise HTTPException(status_code=422, detail=err)

        record.update({"bytesTransferred": actual_size, "progress": 99, "deliveryStage": "verifying"})
        await broadcast("transfer:update", record)

        disk_sha256 = compute_file_sha256_from_disk(temp_path)
        if expected_sha256 and disk_sha256 != expected_sha256:
            temp_path.unlink(missing_ok=True)
            err = (
                f"Transfer integrity error: SHA-256 checksum mismatch "
                f"(expected {expected_sha256[:12]}..., got {disk_sha256[:12]}...)."
            )
            record.update({"status": "failed", "integrityVerified": False, "errorMessage": err, "completedAt": int(time.time() * 1000)})
            await broadcast("transfer:update", record)
            raise HTTPException(status_code=422, detail=err)

        os.replace(temp_path, final_path)
        elapsed_ms = max(1, int(time.time() * 1000) - started)
        record.update({
            "sizeBytes": actual_size,
            "bytesTransferred": actual_size,
            "progress": 100,
            "speedBps": int((actual_size / elapsed_ms) * 1000),
            "status": "completed",
            "completedAt": int(time.time() * 1000),
            "sha256": disk_sha256,
            "integrityVerified": bool(expected_sha256 and disk_sha256 == expected_sha256),
            "downloadUrl": f"/api/files/{tid}/download",
            "_filePath": str(final_path),
        })
        await broadcast("transfer:update", record)
        return JSONResponse({"transfer": record}, status_code=201)
    except HTTPException:
        raise
    except OSError as exc:
        temp_path.unlink(missing_ok=True)
        record.update({"status": "failed", "integrityVerified": False, "errorMessage": f"Storage error: {exc}"})
        await broadcast("transfer:update", record)
        raise HTTPException(status_code=507, detail=f"Storage write failed: {exc}") from exc
    except Exception as exc:
        temp_path.unlink(missing_ok=True)
        record.update({"status": "failed", "integrityVerified": False, "errorMessage": "Transfer interrupted."})
        await broadcast("transfer:update", record)
        raise HTTPException(status_code=499, detail=f"Transfer interrupted: {exc}") from exc
    finally:
        release_destination_reservation(final_path)
        if upload_file_obj is not None:
            await upload_file_obj.close()


@app.get("/api/files/{transfer_id}/download")
def download_file(transfer_id: str):
    record = transfers.get(transfer_id)
    if not record or record.get("status") != "completed":
        raise HTTPException(status_code=404, detail="File not found.")
    file_path = Path(record.get("_filePath", "")).resolve()
    base_dir = Path(record.get("savedFolder", server_config["downloadDir"])).resolve()
    if not str(file_path).startswith(str(base_dir) + os.sep) or not file_path.is_file():
        raise HTTPException(status_code=404, detail="File missing on disk.")

    def iter_file():
        with open(file_path, "rb") as f:
            while True:
                chunk = f.read(CHUNK_SIZE)
                if not chunk:
                    break
                yield chunk

    mime = record.get("mimeType") or mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
    ascii_name = re.sub(r'[^\x20-\x7E]|["\\]', "_", file_path.name)
    encoded_name = quote(file_path.name)
    file_size = file_path.stat().st_size
    headers = {
        "Content-Disposition": f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{encoded_name}',
        "Content-Length": str(file_size),
        "Cache-Control": "no-store, no-transform",
        "Content-Encoding": "identity",
        "X-Content-Type-Options": "nosniff",
        "X-Original-Mime-Type": mime,
        "X-File-Size": str(file_size),
    }
    if record.get("sha256"):
        headers["X-File-Sha256"] = str(record["sha256"])
    return StreamingResponse(iter_file(), media_type="application/octet-stream", headers=headers)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    cid = uuid.uuid4().hex
    ws_clients[cid] = {
        "ws": ws,
        "role": "phone",
        "name": "Device",
        "ip": ws.client.host if ws.client else "",
        "connectedAt": int(time.time() * 1000),
    }

    def public_peers():
        return [
            {"id": k, "role": v["role"], "name": v["name"], "ip": v["ip"], "connectedAt": v["connectedAt"]}
            for k, v in ws_clients.items()
        ]

    await ws.send_text(json.dumps({
        "event": "session:init",
        "payload": {
            "selfId": cid,
            "devices": public_peers(),
            "transfers": sorted(transfers.values(), key=lambda x: x["startedAt"], reverse=True),
        },
    }))

    try:
        while True:
            raw = await ws.receive_text()
            msg = json.loads(raw)
            ev = msg.get("event")
            payload = msg.get("payload") or {}
            if ev == "device:hello":
                ws_clients[cid].update({
                    "role": payload.get("role") or msg.get("role", "phone"),
                    "name": payload.get("name") or msg.get("name", "Android Device"),
                })
                await broadcast("devices:update", {"devices": public_peers()})
            elif ev == "transfer:queue":
                for item in payload.get("items", []):
                    tid = item.get("id")
                    if tid and tid not in transfers:
                        transfers[tid] = {
                            "id": tid,
                            "filename": item.get("filename", "file"),
                            "originalName": item.get("filename", "file"),
                            "sizeBytes": item.get("sizeBytes", 0),
                            "mimeType": item.get("mimeType", "application/octet-stream"),
                            "direction": item.get("direction", "phone-to-pc"),
                            "status": "queued",
                            "progress": 0,
                            "bytesTransferred": 0,
                            "speedBps": 0,
                            "startedAt": int(time.time() * 1000),
                            "savedFolder": server_config["downloadDir"],
                        }
                        await broadcast("transfer:update", transfers[tid])
            elif ev == "device:disconnect":
                await broadcast("devices:update", {"devices": public_peers()})
    except WebSocketDisconnect:
        ws_clients.pop(cid, None)
        await broadcast("devices:update", {"devices": public_peers()})


dist_dir = Path(__file__).resolve().parent.parent / "dist"
if dist_dir.is_dir():
    app.mount("/", StaticFiles(directory=str(dist_dir), html=True), name="static")

if __name__ == "__main__":
    ips = get_lan_ips()
    print(f"\nLocalDrop Windows Server running on http://{ips[0]}:{PORT}")
    print(f"Download destination: {server_config['downloadDir']}\n")
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
