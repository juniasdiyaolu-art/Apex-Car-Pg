import { useEffect, useState } from 'react';
import { Check, Download, FolderCog, Laptop, Smartphone, X } from 'lucide-react';
import type { NativeBundle, NetworkInfo } from '../types/localdrop';

interface SetupGuideModalProps {
  open: boolean;
  networkInfo: NetworkInfo | null;
  targetBaseUrl: string;
  onSaveSettings: (updates: { downloadDir?: string; pcName?: string }) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

export function SetupGuideModal({
  open,
  networkInfo,
  targetBaseUrl,
  onSaveSettings,
  onClose,
}: SetupGuideModalProps) {
  const [tab, setTab] = useState<'settings' | 'windows' | 'android'>('settings');
  const [downloadDir, setDownloadDir] = useState(networkInfo?.downloadDir || '');
  const [pcName, setPcName] = useState(networkInfo?.hostname || '');
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [nativeBundle, setNativeBundle] = useState<NativeBundle | null>(null);
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);

  useEffect(() => {
    if (networkInfo) {
      setDownloadDir(networkInfo.downloadDir);
      setPcName(networkInfo.hostname);
    }
  }, [networkInfo]);

  useEffect(() => {
    if (!open || nativeBundle) return;
    fetch(`${targetBaseUrl}/api/native-files`)
      .then((r) => r.json())
      .then((data: NativeBundle) => setNativeBundle(data))
      .catch(() => {
        // Non-fatal
      });
  }, [open, nativeBundle, targetBaseUrl]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveFeedback(null);
    const res = await onSaveSettings({ downloadDir, pcName });
    if (res.ok) {
      setSaveFeedback({ type: 'ok', text: 'Windows PC settings saved.' });
    } else {
      setSaveFeedback({ type: 'err', text: res.error || 'Could not update settings.' });
    }
  };

  const activeFiles =
    tab === 'windows' ? nativeBundle?.windows || [] : tab === 'android' ? nativeBundle?.android || [] : [];
  const currentFile = activeFiles[selectedFileIndex] || activeFiles[0];

  const downloadSourceFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="PC Destination and Native Setup"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-800 bg-[#111827] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <h2 className="text-lg font-semibold text-white">Windows PC Settings & Native Source</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup modal"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-[#0B1220] text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex gap-1 border-b border-slate-800 px-6 py-2.5">
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'settings' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FolderCog className="h-3.5 w-3.5" />
            PC Destination
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('windows');
              setSelectedFileIndex(0);
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'windows' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Laptop className="h-3.5 w-3.5" />
            Windows Python Server
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('android');
              setSelectedFileIndex(0);
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'android' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" />
            Android 10+ Kotlin App
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {tab === 'settings' && (
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label htmlFor="pc-name-input" className="block text-xs font-medium text-slate-300">
                  Windows PC Display Name
                </label>
                <input
                  id="pc-name-input"
                  type="text"
                  value={pcName}
                  onChange={(e) => setPcName(e.target.value)}
                  className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-700 bg-[#0B1220] px-3.5 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="download-dir-input" className="block text-xs font-medium text-slate-300">
                  Windows Download Destination Folder
                </label>
                <input
                  id="download-dir-input"
                  type="text"
                  value={downloadDir}
                  onChange={(e) => setDownloadDir(e.target.value)}
                  placeholder="C:\Users\YourName\Downloads\LocalDrop"
                  className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-700 bg-[#0B1220] px-3.5 py-2 font-mono text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                />
                <p className="mt-1.5 text-xs text-slate-400">
                  Protected system folders (Windows, Program Files, /etc) are blocked automatically for safety.
                </p>
              </div>

              {saveFeedback && (
                <div
                  role="status"
                  className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    saveFeedback.type === 'ok'
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                      : 'border-rose-500/40 bg-rose-950/30 text-rose-300'
                  }`}
                >
                  {saveFeedback.type === 'ok' && <Check className="h-4 w-4 shrink-0" />}
                  <span>{saveFeedback.text}</span>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  className="min-h-[42px] rounded-xl bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-500"
                >
                  Save Folder Settings
                </button>
              </div>
            </form>
          )}

          {(tab === 'windows' || tab === 'android') && (
            <div className="space-y-4">
              <p className="text-sm text-slate-300">
                {tab === 'windows'
                  ? 'Run this lightweight FastAPI server on Windows 10/11 (under 35MB RAM on a 4GB HP Pavilion) for direct Wi-Fi or phone hotspot transfers without internet.'
                  : 'Open these Kotlin source files in Android Studio to build the native Android 10+ APK with scoped storage permissions and 64KB OkHttp streaming.'}
              </p>

              <div className="flex flex-wrap gap-2">
                {activeFiles.map((file, idx) => (
                  <button
                    key={file.name}
                    type="button"
                    onClick={() => setSelectedFileIndex(idx)}
                    className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors ${
                      selectedFileIndex === idx
                        ? 'border-blue-500 bg-blue-600/20 text-blue-300'
                        : 'border-slate-800 bg-[#0B1220] text-slate-400 hover:text-white'
                    }`}
                  >
                    {file.name}
                  </button>
                ))}
              </div>

              {currentFile && (
                <div className="rounded-xl border border-slate-800 bg-[#090D16]">
                  <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
                    <span className="font-mono text-xs text-slate-300">{currentFile.name}</span>
                    <button
                      type="button"
                      onClick={() => downloadSourceFile(currentFile.name, currentFile.content)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600/20 px-3 py-1 text-xs font-medium text-blue-300 hover:bg-blue-600 hover:text-white"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download File
                    </button>
                  </div>
                  <pre className="max-h-72 overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-300">
                    <code>{currentFile.content}</code>
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
