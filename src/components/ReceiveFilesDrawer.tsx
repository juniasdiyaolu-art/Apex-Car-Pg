import { Download, FolderDown, X } from 'lucide-react';
import type { DeviceRole, DownloadState, TransferRecord } from '../types/localdrop';
import { formatBytes } from '../utils/transferLogic';

interface ReceiveFilesDrawerProps {
  open: boolean;
  role: DeviceRole;
  transfers: TransferRecord[];
  downloadStates: Record<string, DownloadState>;
  downloadDir?: string;
  onDownload: (record: TransferRecord) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

export function ReceiveFilesDrawer({
  open,
  role,
  transfers,
  downloadStates,
  downloadDir,
  onDownload,
  onClose,
}: ReceiveFilesDrawerProps) {
  if (!open) return null;

  const incomingDirection = role === 'phone' ? 'pc-to-phone' : 'phone-to-pc';
  const incomingFiles = transfers.filter(
    (t) => t.status === 'completed' && t.direction === incomingDirection && t.downloadUrl
  );
  const allCompleted = transfers.filter((t) => t.status === 'completed' && t.downloadUrl);
  const displayFiles = incomingFiles.length > 0 ? incomingFiles : allCompleted;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={role === 'phone' ? 'Receive files from PC' : 'Files received from Phone'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-[#111827] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600/20 text-blue-400">
              <FolderDown className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">
                {role === 'phone' ? 'Receive Files from PC' : 'Files Received from Phone'}
              </h2>
              <p className="text-xs text-slate-400">
                {role === 'phone'
                  ? 'Tap Save File to verify SHA-256 and download directly to your Android Downloads folder.'
                  : `Saved on Windows PC in: ${downloadDir || 'localdrop_data/downloads'}`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close receive files dialog"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-[#0B1220] text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 max-h-80 overflow-y-auto">
          {displayFiles.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B1220] p-8 text-center">
              <p className="text-sm font-medium text-slate-200">No incoming files ready yet</p>
              <p className="mt-1 text-xs text-slate-400">
                {role === 'phone'
                  ? 'Select files on your Windows PC and click Send Files to Phone. They will appear here automatically.'
                  : 'Select files on your Android phone and tap Send Files to PC. They will stream directly to your PC.'}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-800">
              {displayFiles.map((file) => {
                const dlState = downloadStates[file.id];
                const isSaving = dlState && (dlState.status === 'downloading' || dlState.status === 'verifying');
                return (
                  <li key={file.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-100">
                        {file.filename}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400 tabular-nums">
                        <span className="font-mono">{formatBytes(file.sizeBytes)}</span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span>{file.direction === 'pc-to-phone' ? 'From PC' : 'From Phone'}</span>
                        {file.integrityVerified && file.sha256 && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-mono text-emerald-300/90">
                              SHA-256 ({file.sha256.slice(0, 8)})
                            </span>
                          </>
                        )}
                      </div>
                      {dlState?.status === 'error' && dlState.error && (
                        <p role="alert" className="mt-1 text-xs text-rose-300">
                          {dlState.error}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(isSaving)}
                      onClick={() => void onDownload(file)}
                      aria-label={`Save original file ${file.filename} from drawer`}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {dlState?.status === 'verifying'
                        ? 'Verifying...'
                        : dlState?.status === 'downloading'
                          ? `Saving ${dlState.progress}%`
                          : 'Save File'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="mt-5 flex justify-end border-t border-slate-800 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-xl border border-slate-700 bg-[#0B1220] px-4 py-2 text-sm font-medium text-slate-200 hover:text-white"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
