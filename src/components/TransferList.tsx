import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  File as FileIcon,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { DownloadState, TransferRecord } from '../types/localdrop';
import type { FileCategory } from '../utils/transferLogic';
import { formatBytes, formatEta, formatSpeed } from '../utils/transferLogic';

interface TransferListProps {
  activeTransfers: TransferRecord[];
  recentTransfers: TransferRecord[];
  downloadStates: Record<string, DownloadState>;
  onCancel: (id: string) => void;
  onRetry: (record: TransferRecord) => void;
  onDelete: (id: string) => void;
  onClearHistory: () => void;
  onDownload: (record: TransferRecord) => Promise<{ ok: boolean; error?: string }>;
}

type HistoryFilter = 'all' | 'completed' | 'failed';

function CategoryGlyph({ category }: { category: FileCategory }) {
  const cls = 'h-4 w-4 text-blue-400';
  switch (category) {
    case 'video':
      return <FileVideo className={cls} />;
    case 'audio':
      return <FileAudio className={cls} />;
    case 'image':
      return <FileImage className={cls} />;
    case 'document':
      return <FileText className={cls} />;
    case 'archive':
      return <FileArchive className={cls} />;
    default:
      return <FileIcon className={cls} />;
  }
}

export function TransferList({
  activeTransfers,
  recentTransfers,
  downloadStates,
  onCancel,
  onRetry,
  onDelete,
  onClearHistory,
  onDownload,
}: TransferListProps) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [query, setQuery] = useState('');

  const filteredRecent = useMemo(() => {
    const q = query.trim().toLowerCase();
    return recentTransfers.filter((item) => {
      if (filter === 'completed' && item.status !== 'completed') return false;
      if (filter === 'failed' && item.status !== 'failed' && item.status !== 'cancelled') return false;
      if (q && !item.filename.toLowerCase().includes(q) && !item.originalName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [recentTransfers, filter, query]);

  return (
    <div id="transfers" className="space-y-6">
      {/* Transfer Progress Section */}
      <section
        aria-label="Transfer Progress"
        className="rounded-2xl border border-slate-800/90 bg-[#111827] p-6"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold text-slate-100">Transfer Progress</h2>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {activeTransfers.length} active
          </span>
        </div>

        {activeTransfers.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">
            No active transfers right now. Select files above to begin streaming at original quality.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-800/80" data-testid="active-transfers-list">
            {activeTransfers.map((item) => {
              const remaining = Math.max(0, item.sizeBytes - item.bytesTransferred);
              return (
                <li key={item.id} className="py-3.5 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#0B1220]">
                        <CategoryGlyph category={item.category} />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-slate-100">
                          {item.filename}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
                          <span>
                            {item.deliveryStage === 'hashing'
                              ? 'Calculating SHA-256'
                              : item.deliveryStage === 'verifying'
                                ? 'Verifying SHA-256 on disk'
                                : item.deliveryStage === 'downloading'
                                  ? 'Saving to device'
                                  : item.direction === 'phone-to-pc'
                                    ? 'Phone to PC'
                                    : 'PC to Phone'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {formatBytes(item.bytesTransferred)} / {formatBytes(item.sizeBytes)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-blue-400">
                            {item.status === 'queued' ? 'Queued' : `${item.progress}%`}
                          </span>
                          {item.status === 'transferring' && item.deliveryStage !== 'hashing' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">{formatSpeed(item.speedBps)}</span>
                              <span aria-hidden="true">·</span>
                              <span>ETA {formatEta(remaining, item.speedBps)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onCancel(item.id)}
                      aria-label={`Cancel transfer ${item.filename}`}
                      className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1220] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-rose-500/60 hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                      Cancel
                    </button>
                  </div>

                  <div
                    role="progressbar"
                    aria-valuenow={item.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Progress for ${item.filename}`}
                    className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800"
                  >
                    <div
                      className="h-full bg-blue-500 transition-[width] duration-150 ease-out"
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Recent Transfers Section */}
      <section
        aria-label="Recent Transfers"
        className="rounded-2xl border border-slate-800/90 bg-[#111827] p-6"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Recent Transfers</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Original quality preserved · Zero compression applied
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Filter recent transfers"
              className="flex items-center gap-1 rounded-xl border border-slate-800 bg-[#0B1220] p-1"
            >
              {(['all', 'completed', 'failed'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab}
                  onClick={() => setFilter(tab)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {tab === 'failed' ? 'Failed / Cancelled' : tab}
                </button>
              ))}
            </div>

            {recentTransfers.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0B1220] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            )}
          </div>
        </div>

        {recentTransfers.length > 0 && (
          <div className="relative mt-4">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              aria-label="Search recent transfers"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by file name..."
              className="min-h-[40px] w-full rounded-xl border border-slate-800 bg-[#0B1220] pl-10 pr-4 text-sm text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>
        )}

        {filteredRecent.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-slate-800 bg-[#0B1220]/60 px-4 py-8 text-center text-sm text-slate-400">
            {recentTransfers.length === 0
              ? 'Completed and failed transfers will appear here.'
              : 'No transfers match the selected filter.'}
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-slate-800/80" data-testid="recent-transfers-list">
            {filteredRecent.map((item) => {
              const dlState = downloadStates[item.id];
              const isSaving = dlState && (dlState.status === 'downloading' || dlState.status === 'verifying');
              const wasRenamed = item.filename !== item.originalName;

              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-3 py-3.5 first:pt-1 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#0B1220]">
                      <CategoryGlyph category={item.category} />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-100">
                        {item.filename}
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 tabular-nums">
                        <span className="font-mono text-slate-300">{formatBytes(item.sizeBytes)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.direction === 'phone-to-pc' ? 'Phone to PC' : 'PC to Phone'}</span>
                        <span aria-hidden="true">·</span>
                        {item.status === 'completed' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Completed
                            {item.speedBps > 0 ? ` (${formatSpeed(item.speedBps)})` : ''}
                            {item.delivered ? ' · Saved' : ''}
                          </span>
                        ) : item.status === 'cancelled' ? (
                          <span className="inline-flex items-center gap-1 text-amber-400">
                            <XCircle className="h-3.5 w-3.5" />
                            Cancelled
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-400">
                            <AlertCircle className="h-3.5 w-3.5" />
                            Failed
                          </span>
                        )}
                        {item.status === 'completed' && item.integrityVerified && item.sha256 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              title={`SHA-256: ${item.sha256}`}
                              className="font-mono text-emerald-300/90"
                            >
                              SHA-256 Verified ({item.sha256.slice(0, 8)})
                            </span>
                          </>
                        )}
                        {wasRenamed && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-400">
                              Renamed from {item.originalName} to avoid duplicate
                            </span>
                          </>
                        )}
                      </div>

                      {item.errorMessage && item.status !== 'completed' && (
                        <p className="mt-1 text-xs text-rose-300/90">{item.errorMessage}</p>
                      )}
                      {dlState?.status === 'error' && dlState.error && (
                        <p role="alert" className="mt-1 text-xs text-rose-300/90">
                          {dlState.error}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {item.downloadUrl && (
                      <button
                        type="button"
                        disabled={Boolean(isSaving)}
                        onClick={() => void onDownload(item)}
                        aria-label={`Save original file ${item.filename}`}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-600/15 px-3 py-1.5 text-xs font-medium text-blue-300 transition-colors hover:bg-blue-600 hover:text-white disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {dlState?.status === 'verifying'
                          ? 'Verifying...'
                          : dlState?.status === 'downloading'
                            ? `Saving ${dlState.progress}%`
                            : 'Save'}
                      </button>
                    )}
                    {(item.status === 'failed' || item.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={() => onRetry(item)}
                        aria-label={`Retry ${item.filename}`}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B1220] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-blue-500/60 hover:text-white whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDelete(item.id)}
                      aria-label={`Remove ${item.filename} from history`}
                      className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-slate-800 bg-[#0B1220] text-slate-400 transition-colors hover:border-rose-500/50 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
