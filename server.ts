import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Busboy from 'busboy';
import express from 'express';
import type { Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  areOnSameSubnet,
  categorizeFile,
  computeTransferStats,
  isPrivateLanIp,
  validateFileForTransfer,
} from './src/utils/transferLogic.ts';
import type { TransferDirection } from './src/utils/transferLogic.ts';
import {
  computeFileSha256FromDisk,
  getFreeDiskSpaceBytes,
  LocalDropStorage,
  type StoredFileEntry,
} from './server/storage.ts';

const PORT = Number(process.env.PORT || 3000);
const CHUNK_SIZE = 64 * 1024; // 64KB chunks keep RAM flat on 4GB Windows PCs

function normalizeSha256Header(raw: unknown): { value?: string; invalid: boolean } {
  if (typeof raw !== 'string') return { value: undefined, invalid: false };
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { value: undefined, invalid: false };
  if (/^[a-f0-9]{64}$/.test(trimmed)) {
    return { value: trimmed, invalid: false };
  }
  return { value: undefined, invalid: true };
}

function decodeFilenameHeader(raw: string | string[] | undefined): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first || !first.trim()) return 'transferred_file';
  const trimmed = first.trim();
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

function buildContentDisposition(filename: string): string {
  const encoded = encodeURIComponent(filename);
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

interface ConnectedPeer {
  id: string;
  role: 'pc' | 'phone';
  name: string;
  ip: string;
  connectedAt: number;
  ws: WebSocket;
}

function getLanAddresses(): Array<{ name: string; address: string; kind: 'wifi' | 'hotspot' | 'ethernet' | 'other' }> {
  const interfaces = os.networkInterfaces();
  const results: Array<{ name: string; address: string; kind: 'wifi' | 'hotspot' | 'ethernet' | 'other' }> = [];

  for (const [ifaceName, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const info of addrs) {
      if (info.family !== 'IPv4' || info.internal) continue;
      // Ignore 169.254.x.x APIPA link-local addresses — they are unroutable on Wi-Fi/hotspot
      if (info.address.startsWith('169.254.')) continue;
      const lower = ifaceName.toLowerCase();
      let kind: 'wifi' | 'hotspot' | 'ethernet' | 'other' = 'other';
      if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan')) {
        kind = 'wifi';
      } else if (lower.includes('rndis') || lower.includes('usb') || lower.includes('ap') || info.address.startsWith('192.168.43.')) {
        kind = 'hotspot';
      } else if (lower.includes('eth') || lower.includes('en')) {
        kind = 'ethernet';
      }
      results.push({ name: ifaceName, address: info.address, kind });
    }
  }

  // Prioritize real Wi-Fi/hotspot private IPs over ethernet and virtual interfaces
  results.sort((a, b) => {
    const rank = { wifi: 0, hotspot: 1, ethernet: 2, other: 3 };
    return rank[a.kind] - rank[b.kind];
  });
  return results;
}

function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().replace(/^::ffff:/, '');
  }
  return (req.socket.remoteAddress || '127.0.0.1').replace(/^::ffff:/, '');
}

async function startServer() {
  const app = express();
  app.set('etag', false);
  const storage = new LocalDropStorage(os.hostname() || 'Windows-PC');
  const activeAbortHandlers = new Map<string, () => void>();
  const peers = new Map<string, ConnectedPeer>();

  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Range, X-Transfer-Id, X-Transfer-Direction, X-Filename, X-Mime-Type, X-File-Size, X-File-Sha256'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Content-Disposition, X-File-Size, X-File-Sha256, X-Original-Mime-Type'
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  const wss = new WebSocketServer({ noServer: true });

  function getPublicPeers() {
    return Array.from(peers.values()).map((p) => ({
      id: p.id,
      role: p.role,
      name: p.name,
      ip: p.ip,
      connectedAt: p.connectedAt,
    }));
  }

  function broadcast(event: string, payload: unknown) {
    const data = JSON.stringify({ event, payload });
    for (const peer of peers.values()) {
      if (peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.send(data);
      }
    }
  }

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = request.url || '';
    if (reqUrl === '/ws' || reqUrl.startsWith('/ws?')) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (ws, req) => {
    const peerId = crypto.randomUUID();
    const rawForwarded = req.headers['x-forwarded-for'];
    const rawIp = (
      typeof rawForwarded === 'string' && rawForwarded.trim()
        ? rawForwarded.split(',')[0].trim()
        : req.socket.remoteAddress || '127.0.0.1'
    ).replace(/^::ffff:/, '');
    let isAlive = true;
    ws.on('pong', () => {
      isAlive = true;
    });
    const peer: ConnectedPeer = {
      id: peerId,
      role: 'phone',
      name: 'Device',
      ip: rawIp,
      connectedAt: Date.now(),
      ws,
    };
    peers.set(peerId, peer);

    const aliveTimer = setInterval(() => {
      if (!isAlive) {
        clearInterval(aliveTimer);
        ws.terminate();
        return;
      }
      isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 25000);

    ws.send(
      JSON.stringify({
        event: 'session:init',
        payload: {
          selfId: peerId,
          devices: getPublicPeers(),
          transfers: storage.listRecords(),
        },
      })
    );

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as { event?: string; payload?: Record<string, unknown> };
        if (parsed.event === 'device:hello' && parsed.payload) {
          peer.role = parsed.payload.role === 'pc' ? 'pc' : 'phone';
          peer.name =
            typeof parsed.payload.name === 'string' && parsed.payload.name.trim()
              ? parsed.payload.name.trim().slice(0, 48)
              : peer.role === 'pc'
                ? storage.getConfig().pcName
                : 'Android Phone';
          broadcast('devices:update', { devices: getPublicPeers() });
        } else if (parsed.event === 'device:disconnect') {
          const targetId = parsed.payload?.targetId;
          if (typeof targetId === 'string' && peers.has(targetId)) {
            const target = peers.get(targetId);
            target?.ws.send(JSON.stringify({ event: 'session:disconnected', payload: { reason: 'Disconnected by peer.' } }));
            target?.ws.close(1000, 'Disconnected by peer');
            peers.delete(targetId);
          } else {
            // Disconnect remote peers of opposite role
            for (const [id, p] of peers.entries()) {
              if (p.role !== peer.role) {
                p.ws.send(JSON.stringify({ event: 'session:disconnected', payload: { reason: 'Disconnected by peer.' } }));
                p.ws.close(1000, 'Disconnected by peer');
                peers.delete(id);
              }
            }
          }
          broadcast('devices:update', { devices: getPublicPeers() });
        } else if (parsed.event === 'transfer:queue' && Array.isArray(parsed.payload?.items)) {
          for (const rawItem of parsed.payload.items as Array<Record<string, unknown>>) {
            const id = typeof rawItem.id === 'string' ? rawItem.id.slice(0, 64) : '';
            const filename = typeof rawItem.filename === 'string' ? rawItem.filename : '';
            if (!id || !filename || storage.getRecord(id)) continue;
            const sizeBytes = typeof rawItem.sizeBytes === 'number' && Number.isFinite(rawItem.sizeBytes) ? rawItem.sizeBytes : 0;
            const mimeType = typeof rawItem.mimeType === 'string' ? rawItem.mimeType : 'application/octet-stream';
            const direction: TransferDirection = rawItem.direction === 'pc-to-phone' ? 'pc-to-phone' : 'phone-to-pc';
            const queuedEntry: StoredFileEntry = {
              id,
              filename,
              originalName: filename,
              sizeBytes,
              mimeType,
              category: categorizeFile(filename, mimeType),
              direction,
              status: 'queued',
              progress: 0,
              bytesTransferred: 0,
              speedBps: 0,
              startedAt: Date.now(),
              savedFolder: storage.getConfig().downloadDir,
            };
            storage.upsertRecord(queuedEntry, false);
            broadcast('transfer:update', storage.toPublicRecord(queuedEntry));
          }
        } else if (parsed.event === 'ping') {
          ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    ws.on('close', () => {
      clearInterval(aliveTimer);
      peers.delete(peerId);
      broadcast('devices:update', { devices: getPublicPeers() });
    });
  });

  app.get('/api/network', (req: Request, res: Response) => {
    const config = storage.getConfig();
    const addresses = getLanAddresses();
    const primaryIp = addresses[0]?.address || '127.0.0.1';
    const clientIp = extractClientIp(req);
    const sameNetwork =
      clientIp === '127.0.0.1' ||
      clientIp === '::1' ||
      !isPrivateLanIp(clientIp) ||
      areOnSameSubnet(primaryIp, clientIp);

    const freeSpaceBytes = getFreeDiskSpaceBytes(config.downloadDir);

    res.json({
      hostname: config.pcName,
      primaryIp,
      hasLanIp: addresses.length > 0,
      addresses,
      port: PORT,
      clientIp,
      sameNetwork,
      downloadDir: config.downloadDir,
      freeSpaceBytes,
      devices: getPublicPeers(),
    });
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    const config = storage.getConfig();
    res.json({
      ...config,
      freeSpaceBytes: getFreeDiskSpaceBytes(config.downloadDir),
    });
  });

  app.post('/api/settings', (req: Request, res: Response) => {
    const { downloadDir, pcName } = (req.body || {}) as { downloadDir?: string; pcName?: string };
    const result = storage.updateConfig({ downloadDir, pcName });
    if (!result.ok) {
      res.status(400).json({ error: result.error, config: result.config });
      return;
    }
    broadcast('settings:update', result.config);
    res.json({
      ...result.config,
      freeSpaceBytes: getFreeDiskSpaceBytes(result.config.downloadDir),
    });
  });

  app.get('/api/transfers', (_req: Request, res: Response) => {
    res.json({ transfers: storage.listRecords() });
  });

  app.post('/api/transfers/clear', (_req: Request, res: Response) => {
    const removed = storage.clearCompletedAndFailed();
    broadcast('transfers:sync', { transfers: storage.listRecords() });
    res.json({ removed, transfers: storage.listRecords() });
  });

  app.delete('/api/transfers/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const deleted = storage.deleteRecord(id);
    if (!deleted) {
      res.status(404).json({ error: 'Transfer record not found.' });
      return;
    }
    broadcast('transfers:sync', { transfers: storage.listRecords() });
    res.json({ ok: true });
  });

  app.post('/api/transfers/:id/cancel', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const abortFn = activeAbortHandlers.get(id);
    if (abortFn) {
      abortFn();
      res.json({ ok: true });
      return;
    }
    const rec = storage.getRecord(id);
    if (rec && (rec.status === 'transferring' || rec.status === 'queued')) {
      rec.status = 'cancelled';
      rec.errorMessage = 'Transfer cancelled by user.';
      rec.completedAt = Date.now();
      storage.upsertRecord(rec);
      broadcast('transfer:update', storage.toPublicRecord(rec));
      res.json({ ok: true });
      return;
    }
    res.status(404).json({ error: 'Active transfer not found.' });
  });

  // Streaming upload (raw binary application/octet-stream or multipart/form-data) — zero RAM buffering + SHA-256 integrity verification
  app.post('/api/upload', (req: Request, res: Response) => {
    const headerTransferId = typeof req.headers['x-transfer-id'] === 'string' ? req.headers['x-transfer-id'].trim().slice(0, 64) : '';
    const headerDirection = req.headers['x-transfer-direction'] === 'pc-to-phone' ? 'pc-to-phone' : 'phone-to-pc';
    const rawSizeHeader = req.headers['x-file-size'];
    const parsedHeaderSize = typeof rawSizeHeader === 'string' && rawSizeHeader.trim() !== '' ? Number(rawSizeHeader) : NaN;
    const contentLengthHeader =
      typeof req.headers['content-length'] === 'string' && req.headers['content-length'].trim() !== ''
        ? Number(req.headers['content-length'])
        : NaN;

    const shaHeaderCheck = normalizeSha256Header(req.headers['x-file-sha256']);
    const contentType = (req.headers['content-type'] || '').toLowerCase();
    const isMultipart = contentType.includes('multipart/form-data');

    let transferId = headerTransferId || crypto.randomUUID();
    let direction: TransferDirection = headerDirection;
    let hasDeclaredSize = Number.isFinite(parsedHeaderSize) && parsedHeaderSize >= 0;
    let declaredSize = hasDeclaredSize ? parsedHeaderSize : 0;
    if (!isMultipart && !hasDeclaredSize && Number.isFinite(contentLengthHeader) && contentLengthHeader >= 0) {
      hasDeclaredSize = true;
      declaredSize = contentLengthHeader;
    }

    let expectedSha256: string | undefined = shaHeaderCheck.value;
    let malformedSha256 = shaHeaderCheck.invalid;

    let responseSent = false;
    let finalized = false;
    let failed = false;
    let abortedByUser = false;
    let requestEnded = false;
    let streamTruncated = false;

    let activeWriteStream: fs.WriteStream | null = null;
    let activeTempPath: string | null = null;
    let activeFinalPath: string | null = null;
    let releaseReservationFn: (() => void) | null = null;
    let activeEntry: StoredFileEntry | null = null;
    let bytesWritten = 0;
    let uploadStartedAt = Date.now();

    const cleanupTempFile = (tempPath: string | null) => {
      if (tempPath && fs.existsSync(tempPath)) {
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // Ignore cleanup errors
        }
      }
    };

    const failTransfer = (statusCode: number, status: 'failed' | 'cancelled', message: string) => {
      if (failed || finalized) return;
      failed = true;
      if (activeWriteStream && !activeWriteStream.destroyed) {
        activeWriteStream.destroy();
      }
      cleanupTempFile(activeTempPath);
      if (releaseReservationFn) {
        releaseReservationFn();
        releaseReservationFn = null;
      }
      activeAbortHandlers.delete(transferId);

      if (activeEntry) {
        activeEntry.status = status;
        activeEntry.integrityVerified = false;
        activeEntry.errorMessage = message;
        activeEntry.completedAt = Date.now();
        storage.upsertRecord(activeEntry);
        broadcast('transfer:update', storage.toPublicRecord(activeEntry));
      }

      if (!responseSent && !res.headersSent) {
        responseSent = true;
        res.status(statusCode).json({ error: message, transferId, status });
      }
    };

    const finalizeUploadedFile = async () => {
      if (finalized || failed || abortedByUser || responseSent) return;
      if (!activeEntry || !activeTempPath || !activeFinalPath) {
        failTransfer(400, 'failed', 'No file stream received during upload.');
        return;
      }
      if (!requestEnded || streamTruncated) {
        failTransfer(
          499,
          abortedByUser ? 'cancelled' : 'failed',
          abortedByUser ? 'Transfer cancelled by user.' : 'Upload stream was interrupted before completion. Partial file discarded.'
        );
        return;
      }
      if (malformedSha256) {
        failTransfer(422, 'failed', 'Transfer integrity error: invalid SHA-256 checksum provided.');
        return;
      }

      const tempPath = activeTempPath;
      const finalPath = activeFinalPath;
      const entry = activeEntry;

      try {
        // Flush OS file buffers before verifying size and SHA-256 on disk
        try {
          const handle = await fs.promises.open(tempPath, 'r+');
          try {
            await handle.sync();
          } finally {
            await handle.close();
          }
        } catch {
          // writeStream 'close' already flushed and closed descriptor
        }

        const stat = await fs.promises.stat(tempPath);
        if (stat.size !== bytesWritten) {
          failTransfer(
            422,
            'failed',
            `Transfer integrity error: disk size (${stat.size} bytes) does not match received byte count (${bytesWritten} bytes).`
          );
          return;
        }

        if (hasDeclaredSize && stat.size !== declaredSize) {
          failTransfer(
            422,
            'failed',
            `Transfer integrity error: received ${stat.size} bytes, expected ${declaredSize} bytes. Incomplete file discarded.`
          );
          return;
        }

        entry.bytesTransferred = stat.size;
        entry.progress = 99;
        broadcast('transfer:update', { ...storage.toPublicRecord(entry), deliveryStage: 'verifying' });

        const diskSha256 = await computeFileSha256FromDisk(tempPath, CHUNK_SIZE);
        if (failed || abortedByUser || responseSent) {
          cleanupTempFile(tempPath);
          return;
        }

        if (expectedSha256 && diskSha256 !== expectedSha256) {
          failTransfer(
            422,
            'failed',
            `Transfer integrity error: SHA-256 checksum mismatch (expected ${expectedSha256.slice(0, 12)}..., received ${diskSha256.slice(0, 12)}...). Corrupted file was discarded.`
          );
          return;
        }

        finalized = true;
        activeAbortHandlers.delete(transferId);

        fs.renameSync(tempPath, finalPath);
        if (releaseReservationFn) {
          releaseReservationFn();
          releaseReservationFn = null;
        }

        const completedAt = Date.now();
        const stats = computeTransferStats(stat.size, stat.size, completedAt - uploadStartedAt);
        entry.sizeBytes = stat.size;
        entry.bytesTransferred = stat.size;
        entry.progress = 100;
        entry.speedBps = stats.speedBps;
        entry.status = 'completed';
        entry.completedAt = completedAt;
        entry.sha256 = diskSha256;
        entry.expectedSha256 = expectedSha256;
        entry.integrityVerified = Boolean(expectedSha256 && diskSha256 === expectedSha256);
        entry.filePath = finalPath;
        storage.upsertRecord(entry);

        const publicRec = storage.toPublicRecord(entry);
        broadcast('transfer:update', publicRec);
        if (!responseSent && !res.headersSent) {
          responseSent = true;
          res.status(201).json({ transfer: publicRec });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to finalize and verify file on disk.';
        failTransfer(500, 'failed', msg);
      }
    };

    req.on('end', () => {
      requestEnded = true;
    });

    req.on('aborted', () => {
      if (!finalized && !failed) {
        failTransfer(
          499,
          abortedByUser ? 'cancelled' : 'failed',
          abortedByUser ? 'Transfer cancelled by user.' : 'Connection interrupted during transfer.'
        );
      }
    });

    req.on('close', () => {
      if (!requestEnded && !finalized && !failed) {
        failTransfer(
          499,
          abortedByUser ? 'cancelled' : 'failed',
          abortedByUser ? 'Transfer cancelled by user.' : 'Connection closed before file transfer completed.'
        );
      }
    });

    if (!isMultipart) {
      // Raw binary upload path (application/octet-stream): zero multipart framing, exact byte stream
      const originalName = decodeFilenameHeader(req.headers['x-filename']);
      const mimeType =
        (typeof req.headers['x-mime-type'] === 'string' && req.headers['x-mime-type'].trim()) ||
        'application/octet-stream';
      const freeBytes = getFreeDiskSpaceBytes(storage.getConfig().downloadDir);

      const validation = validateFileForTransfer(
        { name: originalName, size: declaredSize, type: mimeType },
        freeBytes ?? undefined
      );

      if (!validation.valid) {
        req.resume();
        const code = validation.error?.includes('Insufficient storage') ? 507 : 400;
        activeEntry = {
          id: transferId,
          filename: originalName,
          originalName,
          sizeBytes: declaredSize,
          mimeType,
          category: validation.category,
          direction,
          status: 'failed',
          progress: 0,
          bytesTransferred: 0,
          speedBps: 0,
          startedAt: Date.now(),
          completedAt: Date.now(),
          errorMessage: validation.error,
          savedFolder: storage.getConfig().downloadDir,
        };
        storage.upsertRecord(activeEntry);
        broadcast('transfer:update', storage.toPublicRecord(activeEntry));
        responseSent = true;
        res.status(code).json({ error: validation.error });
        return;
      }

      if (malformedSha256) {
        req.resume();
        res.status(422).json({ error: 'Transfer integrity error: invalid X-File-Sha256 checksum format.' });
        return;
      }

      const allocated = storage.allocateDestinationFile(originalName);
      activeTempPath = allocated.tempPath;
      activeFinalPath = allocated.finalPath;
      releaseReservationFn = allocated.releaseReservation;

      uploadStartedAt = Date.now();
      let lastBroadcast = 0;

      const entry: StoredFileEntry = {
        id: transferId,
        filename: allocated.finalName,
        originalName,
        sizeBytes: declaredSize,
        mimeType,
        category: categorizeFile(allocated.finalName, mimeType),
        direction,
        status: 'transferring',
        progress: 0,
        bytesTransferred: 0,
        speedBps: 0,
        startedAt: uploadStartedAt,
        expectedSha256,
        savedFolder: allocated.downloadDir,
      };
      activeEntry = entry;
      storage.upsertRecord(entry, false);
      broadcast('transfer:update', storage.toPublicRecord(entry));

      const writeStream = fs.createWriteStream(allocated.tempPath, { highWaterMark: CHUNK_SIZE });
      activeWriteStream = writeStream;

      activeAbortHandlers.set(transferId, () => {
        abortedByUser = true;
        req.unpipe(writeStream);
        req.resume();
        failTransfer(499, 'cancelled', 'Transfer cancelled by user.');
      });

      req.on('data', (chunk: Buffer) => {
        bytesWritten += chunk.length;
        const now = Date.now();
        if (now - lastBroadcast >= 120) {
          lastBroadcast = now;
          const totalForCalc = declaredSize > 0 ? declaredSize : bytesWritten;
          const stats = computeTransferStats(bytesWritten, totalForCalc, now - uploadStartedAt);
          entry.bytesTransferred = bytesWritten;
          entry.progress = Math.min(99, stats.percentage);
          entry.speedBps = stats.speedBps;
          broadcast('transfer:update', { ...storage.toPublicRecord(entry), deliveryStage: 'uploading' });
        }
      });

      req.on('error', (err: Error) => {
        failTransfer(500, abortedByUser ? 'cancelled' : 'failed', `Upload stream interrupted: ${err.message}`);
      });

      writeStream.on('error', (err: NodeJS.ErrnoException) => {
        const msg =
          err.code === 'ENOSPC'
            ? 'Insufficient storage on destination drive while writing file.'
            : `Disk write error: ${err.message}`;
        failTransfer(err.code === 'ENOSPC' ? 507 : 500, 'failed', msg);
      });

      writeStream.on('close', () => {
        if (!failed && !abortedByUser) {
          void finalizeUploadedFile();
        }
      });

      req.pipe(writeStream);
      return;
    }

    // Multipart/form-data fallback (Android / curl) — waits for BOTH writeStream 'close' and busboy 'finish'
    let busboy: Busboy.Busboy;
    try {
      busboy = Busboy({
        headers: req.headers,
        defParamCharset: 'utf8',
        highWaterMark: CHUNK_SIZE,
      });
    } catch {
      res.status(400).json({ error: 'Invalid upload request headers.' });
      return;
    }

    let fileProcessed = false;
    let writeStreamClosed = false;
    let busboyFinished = false;

    const tryFinalizeMultipart = () => {
      if (writeStreamClosed && busboyFinished && !failed && !abortedByUser) {
        void finalizeUploadedFile();
      }
    };

    busboy.on('field', (name, val) => {
      if (name === 'transferId' && val.trim()) {
        transferId = val.trim().slice(0, 64);
      } else if (name === 'direction' && (val === 'phone-to-pc' || val === 'pc-to-phone')) {
        direction = val;
      } else if (name === 'totalSize') {
        const parsed = Number(val);
        if (Number.isFinite(parsed) && parsed >= 0) {
          hasDeclaredSize = true;
          declaredSize = parsed;
        }
      } else if (name === 'sha256' || name === 'expectedSha256') {
        const check = normalizeSha256Header(val);
        expectedSha256 = check.value;
        malformedSha256 = check.invalid;
        if (activeEntry) {
          activeEntry.expectedSha256 = check.value;
        }
      }
    });

    busboy.on('file', (_fieldname, fileStream, info) => {
      fileProcessed = true;
      const originalName = info.filename || 'transferred_file';
      const mimeType = info.mimeType || 'application/octet-stream';
      const freeBytes = getFreeDiskSpaceBytes(storage.getConfig().downloadDir);

      const validation = validateFileForTransfer(
        { name: originalName, size: declaredSize, type: mimeType },
        freeBytes ?? undefined
      );

      if (!validation.valid) {
        fileStream.resume();
        const code = validation.error?.includes('Insufficient storage') ? 507 : 400;
        activeEntry = {
          id: transferId,
          filename: originalName,
          originalName,
          sizeBytes: declaredSize,
          mimeType,
          category: validation.category,
          direction,
          status: 'failed',
          progress: 0,
          bytesTransferred: 0,
          speedBps: 0,
          startedAt: Date.now(),
          completedAt: Date.now(),
          errorMessage: validation.error,
          savedFolder: storage.getConfig().downloadDir,
        };
        storage.upsertRecord(activeEntry);
        broadcast('transfer:update', storage.toPublicRecord(activeEntry));
        responseSent = true;
        res.status(code).json({ error: validation.error });
        return;
      }

      const allocated = storage.allocateDestinationFile(originalName);
      activeTempPath = allocated.tempPath;
      activeFinalPath = allocated.finalPath;
      releaseReservationFn = allocated.releaseReservation;

      uploadStartedAt = Date.now();
      let lastBroadcast = 0;

      const entry: StoredFileEntry = {
        id: transferId,
        filename: allocated.finalName,
        originalName,
        sizeBytes: declaredSize,
        mimeType,
        category: categorizeFile(allocated.finalName, mimeType),
        direction,
        status: 'transferring',
        progress: 0,
        bytesTransferred: 0,
        speedBps: 0,
        startedAt: uploadStartedAt,
        expectedSha256,
        savedFolder: allocated.downloadDir,
      };
      activeEntry = entry;
      storage.upsertRecord(entry, false);
      broadcast('transfer:update', storage.toPublicRecord(entry));

      const writeStream = fs.createWriteStream(allocated.tempPath, { highWaterMark: CHUNK_SIZE });
      activeWriteStream = writeStream;

      activeAbortHandlers.set(transferId, () => {
        abortedByUser = true;
        fileStream.unpipe(writeStream);
        fileStream.resume();
        failTransfer(499, 'cancelled', 'Transfer cancelled by user.');
      });

      fileStream.on('data', (chunk: Buffer) => {
        bytesWritten += chunk.length;
        const now = Date.now();
        if (now - lastBroadcast >= 120) {
          lastBroadcast = now;
          const totalForCalc = declaredSize > 0 ? declaredSize : bytesWritten;
          const stats = computeTransferStats(bytesWritten, totalForCalc, now - uploadStartedAt);
          entry.bytesTransferred = bytesWritten;
          entry.progress = Math.min(99, stats.percentage);
          entry.speedBps = stats.speedBps;
          broadcast('transfer:update', { ...storage.toPublicRecord(entry), deliveryStage: 'uploading' });
        }
      });

      fileStream.on('limit', () => {
        streamTruncated = true;
      });

      fileStream.on('end', () => {
        if ((fileStream as unknown as { truncated?: boolean }).truncated) {
          streamTruncated = true;
        }
      });

      writeStream.on('error', (err: NodeJS.ErrnoException) => {
        const msg =
          err.code === 'ENOSPC'
            ? 'Insufficient storage on destination drive while writing file.'
            : `Disk write error: ${err.message}`;
        failTransfer(err.code === 'ENOSPC' ? 507 : 500, 'failed', msg);
      });

      fileStream.on('error', (err: Error) => {
        failTransfer(500, abortedByUser ? 'cancelled' : 'failed', `Stream interrupted: ${err.message}`);
      });

      writeStream.on('close', () => {
        writeStreamClosed = true;
        tryFinalizeMultipart();
      });

      fileStream.pipe(writeStream);
    });

    busboy.on('error', (err: Error) => {
      failTransfer(400, 'failed', `Upload stream error: ${err.message}`);
    });

    busboy.on('finish', () => {
      busboyFinished = true;
      if (!fileProcessed && !responseSent && !res.headersSent) {
        responseSent = true;
        res.status(400).json({ error: 'No file attached to upload request.' });
        return;
      }
      tryFinalizeMultipart();
    });

    req.pipe(busboy);
  });

  // Streaming download with HTTP Range support, zero compression, and SHA-256 verification headers
  app.get('/api/files/:id/download', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const found = storage.getDownloadableFile(id);
    if (!found) {
      res.status(404).json({ error: 'File is no longer available on the server.' });
      return;
    }

    const { entry, filePath, size } = found;
    const mime = entry.mimeType || 'application/octet-stream';
    const range = req.headers.range;

    res.setHeader('Content-Disposition', buildContentDisposition(entry.filename));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Original-Mime-Type', mime);
    res.setHeader('X-File-Size', String(size));
    if (entry.sha256) {
      res.setHeader('X-File-Sha256', entry.sha256);
    }

    if (range) {
      const match = range.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        if (start >= size || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(filePath, { start, end, highWaterMark: CHUNK_SIZE }).pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(size));
    const downloadTransferId = `dl_${entry.id}_${crypto.randomUUID().slice(0, 8)}`;
    const dlStartedAt = Date.now();
    let dlBytesSent = 0;
    let dlLastBroadcast = 0;
    let dlFinished = false;
    let dlCancelled = false;

    const emitDownloadProgress = (status: 'transferring' | 'cancelled' | 'failed', errorMessage?: string) => {
      const stats = computeTransferStats(dlBytesSent, size, Date.now() - dlStartedAt);
      broadcast('transfer:update', {
        id: downloadTransferId,
        filename: entry.filename,
        originalName: entry.originalName,
        sizeBytes: size,
        mimeType: mime,
        category: entry.category || categorizeFile(entry.filename, mime),
        direction: entry.direction,
        status,
        progress: stats.percentage,
        bytesTransferred: dlBytesSent,
        speedBps: stats.speedBps,
        startedAt: dlStartedAt,
        completedAt: status === 'transferring' ? undefined : Date.now(),
        errorMessage,
        deliveryStage: 'downloading',
      });
    };

    emitDownloadProgress('transferring');

    const stream = fs.createReadStream(filePath, { highWaterMark: CHUNK_SIZE });
    activeAbortHandlers.set(downloadTransferId, () => {
      dlCancelled = true;
      stream.destroy();
      res.destroy();
      activeAbortHandlers.delete(downloadTransferId);
      emitDownloadProgress('cancelled', 'Download cancelled by user.');
    });

    stream.on('data', (chunk: Buffer | string) => {
      const len = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      dlBytesSent += len;
      const now = Date.now();
      if (now - dlLastBroadcast >= 120) {
        dlLastBroadcast = now;
        emitDownloadProgress('transferring');
      }
    });

    res.on('finish', () => {
      dlFinished = true;
      activeAbortHandlers.delete(downloadTransferId);
      entry.delivered = true;
      storage.upsertRecord(entry);
      broadcast('delivery:complete', {
        downloadTransferId,
        sourceTransferId: entry.id,
        transfer: storage.toPublicRecord(entry),
      });
    });

    res.on('close', () => {
      activeAbortHandlers.delete(downloadTransferId);
      if (!dlFinished && !dlCancelled) {
        stream.destroy();
        emitDownloadProgress('failed', 'Download connection interrupted.');
      }
    });

    stream.on('error', () => {
      activeAbortHandlers.delete(downloadTransferId);
      if (!dlFinished && !dlCancelled) {
        emitDownloadProgress('failed', 'Failed to stream file from disk.');
      }
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream file from disk.' });
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);
  });

  // Native companion source download endpoint (Windows Python FastAPI & Android Kotlin)
  app.get('/api/native-files', (_req: Request, res: Response) => {
    const safeRead = (relPath: string) => {
      const full = path.resolve(process.cwd(), relPath);
      return fs.existsSync(full) ? fs.readFileSync(full, 'utf-8') : '';
    };

    res.json({
      windows: [
        { name: 'localdrop_server.py', content: safeRead('windows-server/localdrop_server.py') },
        { name: 'requirements.txt', content: safeRead('windows-server/requirements.txt') },
        { name: 'start_windows.bat', content: safeRead('windows-server/start_windows.bat') },
      ],
      android: [
        { name: 'MainActivity.kt', content: safeRead('android-app/MainActivity.kt') },
        { name: 'TransferClient.kt', content: safeRead('android-app/TransferClient.kt') },
        { name: 'AndroidManifest.xml', content: safeRead('android-app/AndroidManifest.xml') },
        { name: 'build.gradle.kts', content: safeRead('android-app/build.gradle.kts') },
      ],
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*splat', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    const ips = getLanAddresses();
    const primary = ips[0]?.address || '127.0.0.1';
    console.log(`LocalDrop server listening on http://${primary}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start LocalDrop server:', err);
  process.exit(1);
});
