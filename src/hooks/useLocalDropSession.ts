import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectedDevice, DeviceRole, DownloadState, NetworkInfo, TransferRecord } from '../types/localdrop';
import {
  categorizeFile,
  computeTransferStats,
  validateFileForTransfer,
  validateManualEndpoint,
} from '../utils/transferLogic';
import { hashFileSha256, StreamingSha256 } from '../utils/sha256';

export type ConnectionState = 'connecting' | 'connected' | 'waiting' | 'disconnected' | 'error';

interface UseLocalDropOptions {
  initialRole: DeviceRole;
}

export function useLocalDropSession({ initialRole }: UseLocalDropOptions) {
  const [role, setRole] = useState<DeviceRole>(initialRole);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [downloadStates, setDownloadStates] = useState<Record<string, DownloadState>>({});
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [targetBaseUrl, setTargetBaseUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.origin : ''
  );
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const manualDisconnectRef = useRef<boolean>(false);
  const xhrMapRef = useRef<Map<string, XMLHttpRequest>>(new Map());
  const hashAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const localFilesRef = useRef<Map<string, File>>(new Map());
  const cancelledIdsRef = useRef<Set<string>>(new Set());

  const mergeTransferRecord = useCallback((incoming: TransferRecord) => {
    setTransfers((prev) => {
      const idx = prev.findIndex((item) => item.id === incoming.id);
      if (idx === -1) {
        return [incoming, ...prev];
      }
      const next = [...prev];
      // Preserve client-computed live progress/speed within the same stage if server hasn't finalized yet
      const existing = next[idx];
      if (
        existing.status === 'transferring' &&
        incoming.status === 'transferring' &&
        existing.deliveryStage === incoming.deliveryStage &&
        existing.progress > incoming.progress
      ) {
        next[idx] = { ...incoming, progress: existing.progress, speedBps: existing.speedBps || incoming.speedBps };
      } else {
        next[idx] = incoming;
      }
      return next;
    });
  }, []);

  const fetchNetworkAndTransfers = useCallback(async (baseUrl: string) => {
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 5000);
      const [netRes, txRes] = await Promise.all([
        fetch(`${baseUrl}/api/network`, { signal: controller.signal }),
        fetch(`${baseUrl}/api/transfers`, { signal: controller.signal }),
      ]);
      window.clearTimeout(timeout);

      if (!netRes.ok) {
        throw new Error(`PC host returned status ${netRes.status}`);
      }
      const netData = (await netRes.json()) as NetworkInfo;
      setNetworkInfo(netData);
      if (Array.isArray(netData.devices)) {
        setDevices(netData.devices);
      }
      if (txRes.ok) {
        const txData = (await txRes.json()) as { transfers: TransferRecord[] };
        if (Array.isArray(txData.transfers)) {
          setTransfers(txData.transfers);
        }
      }
      setConnectionError(null);
      return netData;
    } catch (err) {
      const message =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Connection timed out. Verify both devices are on the same Wi-Fi or phone hotspot.'
          : err instanceof Error
            ? err.message
            : 'Unable to reach LocalDrop host.';
      setConnectionError(message);
      setConnectionState('error');
      return null;
    }
  }, []);

  const connectSocket = useCallback(
    (baseUrl: string, activeRole: DeviceRole, hostName?: string) => {
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }

      if (pingTimerRef.current) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }

      manualDisconnectRef.current = false;
      setConnectionState('connecting');

      const wsUrl = baseUrl.replace(/^http/i, 'ws') + '/ws';
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        setConnectionState('error');
        setConnectionError('Invalid WebSocket address. Check the IP address and port.');
        return;
      }

      wsRef.current = socket;

      socket.onopen = () => {
        setConnectionError(null);
        socket.send(
          JSON.stringify({
            event: 'device:hello',
            payload: {
              role: activeRole,
              name: activeRole === 'pc' ? hostName || 'Windows PC' : 'Android Smartphone',
            },
          })
        );
        pingTimerRef.current = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ event: 'ping' }));
          }
        }, 20000);
      };

      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as { event: string; payload: any };
          if (msg.event === 'session:init') {
            if (Array.isArray(msg.payload?.devices)) {
              setDevices(msg.payload.devices);
            }
            if (Array.isArray(msg.payload?.transfers)) {
              setTransfers(msg.payload.transfers);
            }
            setConnectionState('connected');
          } else if (msg.event === 'devices:update') {
            if (Array.isArray(msg.payload?.devices)) {
              setDevices(msg.payload.devices);
            }
            setConnectionState('connected');
          } else if (msg.event === 'transfer:update' && msg.payload) {
            const incoming = msg.payload as TransferRecord;
            if (incoming.status === 'cancelled') {
              cancelledIdsRef.current.add(incoming.id);
              const hashCtrl = hashAbortMapRef.current.get(incoming.id);
              if (hashCtrl) {
                hashCtrl.abort();
                hashAbortMapRef.current.delete(incoming.id);
              }
              const activeXhr = xhrMapRef.current.get(incoming.id);
              if (activeXhr) {
                activeXhr.abort();
              }
            }
            mergeTransferRecord(incoming);
          } else if (msg.event === 'delivery:complete' && msg.payload) {
            const { downloadTransferId, transfer } = msg.payload as {
              downloadTransferId?: string;
              transfer?: TransferRecord;
            };
            setTransfers((prev) => {
              const withoutTemp = prev.filter((item) => item.id !== downloadTransferId);
              if (!transfer) return withoutTemp;
              const idx = withoutTemp.findIndex((item) => item.id === transfer.id);
              if (idx === -1) return [transfer, ...withoutTemp];
              const next = [...withoutTemp];
              next[idx] = transfer;
              return next;
            });
          } else if (msg.event === 'transfers:sync' && Array.isArray(msg.payload?.transfers)) {
            setTransfers(msg.payload.transfers as TransferRecord[]);
          } else if (msg.event === 'settings:update' && msg.payload) {
            setNetworkInfo((prev) =>
              prev
                ? {
                    ...prev,
                    downloadDir: msg.payload.downloadDir ?? prev.downloadDir,
                    hostname: msg.payload.pcName ?? prev.hostname,
                  }
                : prev
            );
          } else if (msg.event === 'session:disconnected') {
            manualDisconnectRef.current = true;
            setConnectionState('disconnected');
            setConnectionError(msg.payload?.reason || 'Disconnected from peer device.');
          }
        } catch {
          // Ignore invalid socket JSON
        }
      };

      socket.onerror = () => {
        if (!manualDisconnectRef.current) {
          setConnectionError('Local connection interrupted. Checking network...');
        }
      };

      socket.onclose = () => {
        if (pingTimerRef.current) {
          window.clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }
        if (manualDisconnectRef.current) {
          setConnectionState('disconnected');
          return;
        }
        setConnectionState('waiting');
        reconnectTimerRef.current = window.setTimeout(() => {
          connectSocket(baseUrl, activeRole, hostName);
        }, 2500);
      };
    },
    [mergeTransferRecord]
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const info = await fetchNetworkAndTransfers(targetBaseUrl);
      if (!cancelled) {
        connectSocket(targetBaseUrl, role, info?.hostname);
      }
    })();

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [targetBaseUrl, role, fetchNetworkAndTransfers, connectSocket]);

  // Fallback sync ensures both devices stay updated even if a mobile browser suspends WS briefly
  useEffect(() => {
    if (connectionState === 'disconnected') return;
    const hasActive = transfers.some((t) => t.status === 'transferring' || t.status === 'queued');
    const wsDisconnected = !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN;
    if (!hasActive && !wsDisconnected) return;

    const timer = window.setInterval(() => {
      fetchNetworkAndTransfers(targetBaseUrl);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [connectionState, transfers, targetBaseUrl, fetchNetworkAndTransfers]);

  const disconnect = useCallback(() => {
    manualDisconnectRef.current = true;
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event: 'device:disconnect', payload: {} }));
      wsRef.current.close(1000, 'User disconnected');
    }
    wsRef.current = null;
    setDevices([]);
    setConnectionState('disconnected');
    setConnectionError(null);
  }, []);

  const reconnect = useCallback(async () => {
    manualDisconnectRef.current = false;
    const info = await fetchNetworkAndTransfers(targetBaseUrl);
    connectSocket(targetBaseUrl, role, info?.hostname);
  }, [targetBaseUrl, role, fetchNetworkAndTransfers, connectSocket]);

  const connectManualAddress = useCallback(
    async (rawInput: string): Promise<{ ok: boolean; error?: string }> => {
      const validation = validateManualEndpoint(rawInput, networkInfo?.port || 3000);
      if (!validation.valid) {
        setConnectionError(validation.error || 'Invalid IP address.');
        return { ok: false, error: validation.error };
      }

      // Note: When previewing inside HTTPS cloud sandbox, connecting to plain http:// LAN IPs is blocked by browser mixed-content unless run locally
      if (
        typeof window !== 'undefined' &&
        window.location.protocol === 'https:' &&
        validation.normalizedUrl.startsWith('http://')
      ) {
        // Still allow matching localhost/same host if user enters current host, otherwise explain clearly
        const currentOriginHost = window.location.hostname;
        if (validation.host !== currentOriginHost) {
          const msg =
            'Browser security blocks connecting from an HTTPS preview page to a plain HTTP local IP. Open LocalDrop directly from your local Windows URL (http://<PC-IP>:3000) when transferring on Wi-Fi.';
          setConnectionError(msg);
          return { ok: false, error: msg };
        }
      }

      const info = await fetchNetworkAndTransfers(validation.normalizedUrl);
      if (!info) {
        return {
          ok: false,
          error:
            'Could not reach that IP address. Confirm both devices are on the same Wi-Fi or hotspot and LocalDrop is running on the PC.',
        };
      }
      setTargetBaseUrl(validation.normalizedUrl);
      connectSocket(validation.normalizedUrl, role, info.hostname);
      return { ok: true };
    },
    [networkInfo?.port, fetchNetworkAndTransfers, connectSocket, role]
  );

  const uploadSingleFile = useCallback(
    async (file: File, direction: 'phone-to-pc' | 'pc-to-phone', existingId?: string): Promise<void> => {
      const transferId = existingId || crypto.randomUUID();
      localFilesRef.current.set(transferId, file);

      const validation = validateFileForTransfer(
        { name: file.name, size: file.size, type: file.type },
        networkInfo?.freeSpaceBytes ?? undefined
      );

      if (!validation.valid) {
        mergeTransferRecord({
          id: transferId,
          filename: file.name,
          originalName: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'application/octet-stream',
          category: validation.category,
          direction,
          status: 'failed',
          progress: 0,
          bytesTransferred: 0,
          speedBps: 0,
          startedAt: Date.now(),
          completedAt: Date.now(),
          errorMessage: validation.error,
        });
        return;
      }

      if (cancelledIdsRef.current.has(transferId)) {
        return;
      }

      const startedAt = Date.now();
      const mimeType = file.type || 'application/octet-stream';
      const category = categorizeFile(file.name, mimeType);

      // Step 1: Compute SHA-256 of the unmodified original file in 1MB chunks
      const hashController = new AbortController();
      hashAbortMapRef.current.set(transferId, hashController);
      let lastHashUiUpdate = 0;

      mergeTransferRecord({
        id: transferId,
        filename: file.name,
        originalName: file.name,
        sizeBytes: file.size,
        mimeType,
        category,
        direction,
        status: 'transferring',
        progress: 0,
        bytesTransferred: 0,
        speedBps: 0,
        startedAt,
        deliveryStage: 'hashing',
      });

      let originalSha256: string;
      try {
        originalSha256 = await hashFileSha256(file, {
          signal: hashController.signal,
          onProgress: (bytesHashed, totalBytes) => {
            const now = Date.now();
            if (now - lastHashUiUpdate >= 100 || bytesHashed === totalBytes) {
              lastHashUiUpdate = now;
              const pct = totalBytes > 0 ? Math.min(100, Math.round((bytesHashed / totalBytes) * 100)) : 100;
              mergeTransferRecord({
                id: transferId,
                filename: file.name,
                originalName: file.name,
                sizeBytes: file.size,
                mimeType,
                category,
                direction,
                status: 'transferring',
                progress: pct,
                bytesTransferred: bytesHashed,
                speedBps: 0,
                startedAt,
                deliveryStage: 'hashing',
              });
            }
          },
        });
      } catch (err) {
        hashAbortMapRef.current.delete(transferId);
        const aborted = (err instanceof DOMException && err.name === 'AbortError') || cancelledIdsRef.current.has(transferId);
        mergeTransferRecord({
          id: transferId,
          filename: file.name,
          originalName: file.name,
          sizeBytes: file.size,
          mimeType,
          category,
          direction,
          status: aborted ? 'cancelled' : 'failed',
          progress: 0,
          bytesTransferred: 0,
          speedBps: 0,
          startedAt,
          completedAt: Date.now(),
          errorMessage: aborted ? 'Transfer cancelled by user.' : 'Failed to compute file SHA-256 checksum.',
        });
        return;
      }

      hashAbortMapRef.current.delete(transferId);
      if (cancelledIdsRef.current.has(transferId)) {
        return;
      }

      // Step 2: Stream raw unmodified binary File bytes directly to server (zero multipart encoding/alteration)
      await new Promise<void>((resolve) => {
        const uploadStartedAt = Date.now();
        mergeTransferRecord({
          id: transferId,
          filename: file.name,
          originalName: file.name,
          sizeBytes: file.size,
          mimeType,
          category,
          direction,
          status: 'transferring',
          progress: 0,
          bytesTransferred: 0,
          speedBps: 0,
          startedAt: uploadStartedAt,
          expectedSha256: originalSha256,
          deliveryStage: 'uploading',
        });

        const xhr = new XMLHttpRequest();
        xhrMapRef.current.set(transferId, xhr);
        xhr.open('POST', `${targetBaseUrl}/api/upload`, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.setRequestHeader('X-Transfer-Id', transferId);
        xhr.setRequestHeader('X-Transfer-Direction', direction);
        xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
        xhr.setRequestHeader('X-Mime-Type', mimeType);
        xhr.setRequestHeader('X-File-Size', String(file.size));
        xhr.setRequestHeader('X-File-Sha256', originalSha256);

        xhr.upload.onprogress = (ev) => {
          if (!ev.lengthComputable) return;
          const stats = computeTransferStats(ev.loaded, ev.total, Date.now() - uploadStartedAt);
          const finishedSendingBytes = ev.total > 0 && ev.loaded >= ev.total;
          mergeTransferRecord({
            id: transferId,
            filename: file.name,
            originalName: file.name,
            sizeBytes: file.size,
            mimeType,
            category,
            direction,
            status: 'transferring',
            progress: Math.min(99, stats.percentage),
            bytesTransferred: ev.loaded,
            speedBps: stats.speedBps,
            startedAt: uploadStartedAt,
            expectedSha256: originalSha256,
            deliveryStage: finishedSendingBytes ? 'verifying' : 'uploading',
          });
        };

        xhr.onload = () => {
          xhrMapRef.current.delete(transferId);
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const resJson = JSON.parse(xhr.responseText) as { transfer?: TransferRecord };
              const verifiedTransfer = resJson.transfer;
              if (
                verifiedTransfer &&
                verifiedTransfer.status === 'completed' &&
                verifiedTransfer.integrityVerified === true &&
                verifiedTransfer.sha256 === originalSha256 &&
                verifiedTransfer.sizeBytes === file.size
              ) {
                mergeTransferRecord(verifiedTransfer);
              } else {
                mergeTransferRecord({
                  id: transferId,
                  filename: file.name,
                  originalName: file.name,
                  sizeBytes: file.size,
                  mimeType,
                  category,
                  direction,
                  status: 'failed',
                  progress: 0,
                  bytesTransferred: 0,
                  speedBps: 0,
                  startedAt: uploadStartedAt,
                  completedAt: Date.now(),
                  expectedSha256: originalSha256,
                  integrityVerified: false,
                  errorMessage:
                    'Transfer integrity error: server SHA-256 verification response did not match the original file.',
                });
              }
            } catch {
              mergeTransferRecord({
                id: transferId,
                filename: file.name,
                originalName: file.name,
                sizeBytes: file.size,
                mimeType,
                category,
                direction,
                status: 'failed',
                progress: 0,
                bytesTransferred: 0,
                speedBps: 0,
                startedAt: uploadStartedAt,
                completedAt: Date.now(),
                expectedSha256: originalSha256,
                integrityVerified: false,
                errorMessage: 'Transfer integrity error: invalid verification response from server.',
              });
            }
          } else {
            let errMsg = `Transfer failed (HTTP ${xhr.status}).`;
            try {
              const parsed = JSON.parse(xhr.responseText) as { error?: string };
              if (parsed.error) errMsg = parsed.error;
            } catch {
              // Keep HTTP status error
            }
            mergeTransferRecord({
              id: transferId,
              filename: file.name,
              originalName: file.name,
              sizeBytes: file.size,
              mimeType,
              category,
              direction,
              status: 'failed',
              progress: 0,
              bytesTransferred: 0,
              speedBps: 0,
              startedAt: uploadStartedAt,
              completedAt: Date.now(),
              expectedSha256: originalSha256,
              integrityVerified: false,
              errorMessage: errMsg,
            });
          }
          resolve();
        };

        xhr.onerror = () => {
          xhrMapRef.current.delete(transferId);
          mergeTransferRecord({
            id: transferId,
            filename: file.name,
            originalName: file.name,
            sizeBytes: file.size,
            mimeType,
            category,
            direction,
            status: 'failed',
            progress: 0,
            bytesTransferred: 0,
            speedBps: 0,
            startedAt: uploadStartedAt,
            completedAt: Date.now(),
            expectedSha256: originalSha256,
            integrityVerified: false,
            errorMessage: 'Connection lost during transfer. Check Wi-Fi or hotspot signal.',
          });
          resolve();
        };

        xhr.onabort = () => {
          xhrMapRef.current.delete(transferId);
          mergeTransferRecord({
            id: transferId,
            filename: file.name,
            originalName: file.name,
            sizeBytes: file.size,
            mimeType,
            category,
            direction,
            status: 'cancelled',
            progress: 0,
            bytesTransferred: 0,
            speedBps: 0,
            startedAt: uploadStartedAt,
            completedAt: Date.now(),
            errorMessage: 'Transfer cancelled by user.',
          });
          resolve();
        };

        xhr.send(file);
      });
    },
    [targetBaseUrl, networkInfo?.freeSpaceBytes, mergeTransferRecord]
  );

  const sendFiles = useCallback(
    async (files: FileList | File[], explicitDirection?: 'phone-to-pc' | 'pc-to-phone') => {
      const fileArray = Array.from(files);
      if (fileArray.length === 0) return;

      if (connectionState === 'disconnected') {
        setConnectionError('You are disconnected. Click Connect before sending files.');
        return;
      }

      const direction = explicitDirection || (role === 'phone' ? 'phone-to-pc' : 'pc-to-phone');

      // Pre-create queued items so multi-file selection appears immediately
      const entries = fileArray.map((file) => {
        const id = crypto.randomUUID();
        localFilesRef.current.set(id, file);
        return { id, file };
      });

      for (const { id, file } of entries) {
        mergeTransferRecord({
          id,
          filename: file.name,
          originalName: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'application/octet-stream',
          category: categorizeFile(file.name, file.type),
          direction,
          status: 'queued',
          progress: 0,
          bytesTransferred: 0,
          speedBps: 0,
          startedAt: Date.now(),
        });
      }

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            event: 'transfer:queue',
            payload: {
              items: entries.map(({ id, file }) => ({
                id,
                filename: file.name,
                sizeBytes: file.size,
                mimeType: file.type || 'application/octet-stream',
                direction,
              })),
            },
          })
        );
      }

      // Stream sequentially to keep RAM & Wi-Fi saturation gentle on 4GB HP Pavilion
      for (const { id, file } of entries) {
        if (cancelledIdsRef.current.has(id)) continue;
        await uploadSingleFile(file, direction, id);
      }

      // Refresh free space after batch
      fetchNetworkAndTransfers(targetBaseUrl);
    },
    [connectionState, role, mergeTransferRecord, uploadSingleFile, fetchNetworkAndTransfers, targetBaseUrl]
  );

  const cancelTransfer = useCallback(
    async (transferId: string) => {
      cancelledIdsRef.current.add(transferId);
      const hashCtrl = hashAbortMapRef.current.get(transferId);
      if (hashCtrl) {
        hashCtrl.abort();
        hashAbortMapRef.current.delete(transferId);
      }
      const xhr = xhrMapRef.current.get(transferId);
      if (xhr) {
        xhr.abort();
      }
      setTransfers((prev) =>
        prev.map((item) =>
          item.id === transferId && (item.status === 'transferring' || item.status === 'queued')
            ? {
                ...item,
                status: 'cancelled',
                errorMessage: 'Transfer cancelled by user.',
                completedAt: Date.now(),
              }
            : item
        )
      );
      try {
        await fetch(`${targetBaseUrl}/api/transfers/${encodeURIComponent(transferId)}/cancel`, {
          method: 'POST',
        });
      } catch {
        // Ignore network error during cancel
      }
    },
    [targetBaseUrl]
  );

  const retryTransfer = useCallback(
    async (record: TransferRecord) => {
      const cachedFile = localFilesRef.current.get(record.id);
      if (!cachedFile) {
        setConnectionError('Select the file again to retry this transfer.');
        return;
      }
      await uploadSingleFile(cachedFile, record.direction);
    },
    [uploadSingleFile]
  );

  const deleteTransfer = useCallback(
    async (transferId: string) => {
      setTransfers((prev) => prev.filter((item) => item.id !== transferId));
      try {
        await fetch(`${targetBaseUrl}/api/transfers/${encodeURIComponent(transferId)}`, {
          method: 'DELETE',
        });
      } catch {
        // Ignore
      }
    },
    [targetBaseUrl]
  );

  const clearHistory = useCallback(async () => {
    setTransfers((prev) => prev.filter((item) => item.status === 'transferring' || item.status === 'queued'));
    try {
      await fetch(`${targetBaseUrl}/api/transfers/clear`, { method: 'POST' });
    } catch {
      // Ignore
    }
  }, [targetBaseUrl]);

  const updateSettings = useCallback(
    async (updates: { downloadDir?: string; pcName?: string }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch(`${targetBaseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        });
        const data = await res.json();
        if (!res.ok) {
          return { ok: false, error: data.error || 'Could not update settings.' };
        }
        setNetworkInfo((prev) =>
          prev
            ? {
                ...prev,
                downloadDir: data.downloadDir,
                hostname: data.pcName,
                freeSpaceBytes: data.freeSpaceBytes ?? prev.freeSpaceBytes,
              }
            : prev
        );
        return { ok: true };
      } catch {
        return { ok: false, error: 'Failed to save settings to Windows PC.' };
      }
    },
    [targetBaseUrl]
  );

  const downloadFile = useCallback(
    async (record: TransferRecord): Promise<{ ok: boolean; error?: string }> => {
      if (!record.downloadUrl) {
        return { ok: false, error: 'Download link is not available for this file.' };
      }

      const href = record.downloadUrl.startsWith('http')
        ? record.downloadUrl
        : `${targetBaseUrl}${record.downloadUrl}`;

      const setDlState = (state: DownloadState | null) => {
        setDownloadStates((prev) => {
          if (!state) {
            const next = { ...prev };
            delete next[record.id];
            return next;
          }
          return { ...prev, [record.id]: state };
        });
      };

      const MAX_BLOB_VERIFY_BYTES = 350 * 1024 * 1024;
      const winWithPicker = window as unknown as {
        showSaveFilePicker?: (opts?: { suggestedName?: string }) => Promise<{
          createWritable: () => Promise<{
            write: (data: Uint8Array) => Promise<void>;
            close: () => Promise<void>;
            abort: () => Promise<void>;
          }>;
        }>;
      };

      // Very large files (>350MB) on browsers without File System Access stream directly via browser download manager
      if (record.sizeBytes > MAX_BLOB_VERIFY_BYTES && typeof winWithPicker.showSaveFilePicker !== 'function') {
        const anchor = document.createElement('a');
        anchor.href = href;
        anchor.download = record.filename;
        anchor.rel = 'noopener';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        return { ok: true };
      }

      setDlState({
        status: 'downloading',
        progress: 0,
        bytesReceived: 0,
        totalBytes: record.sizeBytes,
      });

      try {
        const res = await fetch(href, { cache: 'no-store', mode: 'cors' });
        if (!res.ok) {
          let errMsg = `Download failed (HTTP ${res.status}).`;
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson.error) errMsg = errJson.error;
          } catch {
            // Keep HTTP status
          }
          setDlState({
            status: 'error',
            progress: 0,
            bytesReceived: 0,
            totalBytes: record.sizeBytes,
            error: errMsg,
          });
          return { ok: false, error: errMsg };
        }

        const headerSizeRaw = res.headers.get('X-File-Size') || res.headers.get('Content-Length');
        const expectedSize =
          headerSizeRaw && /^\d+$/.test(headerSizeRaw.trim()) ? Number(headerSizeRaw.trim()) : record.sizeBytes;
        const expectedSha = (res.headers.get('X-File-Sha256') || record.sha256 || '').trim().toLowerCase();

        if (!res.body) {
          const buf = new Uint8Array(await res.arrayBuffer());
          const actualSha = new StreamingSha256().update(buf).digestHex();
          if (expectedSize >= 0 && buf.byteLength !== expectedSize) {
            const err = `Download integrity error: received ${buf.byteLength} bytes, expected ${expectedSize} bytes.`;
            setDlState({ status: 'error', progress: 0, bytesReceived: buf.byteLength, totalBytes: expectedSize, error: err });
            return { ok: false, error: err };
          }
          if (expectedSha && actualSha !== expectedSha) {
            const err = 'Download integrity error: SHA-256 checksum mismatch.';
            setDlState({ status: 'error', progress: 0, bytesReceived: buf.byteLength, totalBytes: expectedSize, error: err });
            return { ok: false, error: err };
          }
          const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = record.filename;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
          setDlState(null);
          return { ok: true };
        }

        // Stream directly to disk via File System Access for huge >350MB files when available, else buffer verified chunks
        const useFileSystemPicker =
          record.sizeBytes > MAX_BLOB_VERIFY_BYTES && typeof winWithPicker.showSaveFilePicker === 'function';
        let writableStream: {
          write: (data: Uint8Array) => Promise<void>;
          close: () => Promise<void>;
          abort: () => Promise<void>;
        } | null = null;

        if (useFileSystemPicker && winWithPicker.showSaveFilePicker) {
          const fileHandle = await winWithPicker.showSaveFilePicker({ suggestedName: record.filename });
          writableStream = await fileHandle.createWritable();
        }

        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        const hasher = new StreamingSha256();
        let receivedBytes = 0;
        let lastUi = 0;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            hasher.update(value);
            receivedBytes += value.byteLength;
            if (writableStream) {
              await writableStream.write(value);
            } else {
              chunks.push(new Uint8Array(value));
            }

            const now = Date.now();
            if (now - lastUi >= 100) {
              lastUi = now;
              const pct = expectedSize > 0 ? Math.min(99, Math.round((receivedBytes / expectedSize) * 100)) : 50;
              setDlState({
                status: 'downloading',
                progress: pct,
                bytesReceived: receivedBytes,
                totalBytes: expectedSize,
              });
            }
          }
        } catch (streamErr) {
          if (writableStream) {
            await writableStream.abort().catch(() => {});
          }
          throw streamErr;
        }

        setDlState({
          status: 'verifying',
          progress: 99,
          bytesReceived: receivedBytes,
          totalBytes: expectedSize,
        });

        const actualSha = hasher.digestHex();
        if (expectedSize >= 0 && receivedBytes !== expectedSize) {
          if (writableStream) {
            await writableStream.abort().catch(() => {});
          }
          const err = `Download integrity error: received ${receivedBytes} bytes instead of original ${expectedSize} bytes. Incomplete file was not saved.`;
          setDlState({ status: 'error', progress: 0, bytesReceived: receivedBytes, totalBytes: expectedSize, error: err });
          return { ok: false, error: err };
        }

        if (expectedSha && actualSha !== expectedSha) {
          if (writableStream) {
            await writableStream.abort().catch(() => {});
          }
          const err = `Download integrity error: SHA-256 checksum mismatch (expected ${expectedSha.slice(0, 12)}..., got ${actualSha.slice(0, 12)}...). File was not saved.`;
          setDlState({ status: 'error', progress: 0, bytesReceived: receivedBytes, totalBytes: expectedSize, error: err });
          return { ok: false, error: err };
        }

        if (writableStream) {
          await writableStream.close();
        } else {
          const blob = new Blob(chunks, { type: 'application/octet-stream' });
          if (blob.size !== receivedBytes) {
            const err = `Download integrity error: assembled file size (${blob.size}) differs from received bytes (${receivedBytes}).`;
            setDlState({ status: 'error', progress: 0, bytesReceived: receivedBytes, totalBytes: expectedSize, error: err });
            return { ok: false, error: err };
          }
          const blobUrl = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = blobUrl;
          anchor.download = record.filename;
          document.body.appendChild(anchor);
          anchor.click();
          document.body.removeChild(anchor);
          window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
        }

        setDlState(null);
        return { ok: true };
      } catch (err) {
        const message =
          err instanceof DOMException && err.name === 'AbortError'
            ? 'Save cancelled.'
            : err instanceof Error
              ? err.message
              : 'Failed to download original file.';
        setDlState({
          status: 'error',
          progress: 0,
          bytesReceived: 0,
          totalBytes: record.sizeBytes,
          error: message,
        });
        return { ok: false, error: message };
      }
    },
    [targetBaseUrl]
  );

  const activeTransfers = useMemo(
    () => transfers.filter((t) => t.status === 'transferring' || t.status === 'queued'),
    [transfers]
  );

  const recentTransfers = useMemo(
    () => transfers.filter((t) => t.status !== 'transferring' && t.status !== 'queued'),
    [transfers]
  );

  return {
    role,
    setRole,
    networkInfo,
    devices,
    transfers,
    activeTransfers,
    recentTransfers,
    downloadStates,
    connectionState,
    connectionError,
    setConnectionError,
    targetBaseUrl,
    isOnline,
    disconnect,
    reconnect,
    connectManualAddress,
    sendFiles,
    cancelTransfer,
    retryTransfer,
    deleteTransfer,
    clearHistory,
    downloadFile,
    updateSettings,
    refreshNetwork: () => fetchNetworkAndTransfers(targetBaseUrl),
  };
}
