import { useRef, useState } from 'react';
import { MotionConfig, motion } from 'motion/react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  FolderCog,
  Laptop,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { ConnectedDevicesBar } from './components/ConnectedDevicesBar';
import { QrCodeCard } from './components/QrCodeCard';
import { ReceiveFilesDrawer } from './components/ReceiveFilesDrawer';
import { SetupGuideModal } from './components/SetupGuideModal';
import { TransferList } from './components/TransferList';
import { useLocalDropSession } from './hooks/useLocalDropSession';
import type { DeviceRole } from './types/localdrop';

function detectInitialRole(): DeviceRole {
  if (typeof window === 'undefined') return 'pc';
  const params = new URLSearchParams(window.location.search);
  const deviceParam = params.get('device');
  if (deviceParam === 'phone') return 'phone';
  if (deviceParam === 'pc') return 'pc';
  const ua = navigator.userAgent.toLowerCase();
  if (/android|mobile/.test(ua)) return 'phone';
  return 'pc';
}

export default function App() {
  const [initialRole] = useState<DeviceRole>(detectInitialRole);
  const session = useLocalDropSession({ initialRole });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);

  const isPhone = session.role === 'phone';
  const sendLabel = isPhone ? 'SEND FILES TO PC' : 'SEND FILES TO PHONE';
  const receiveLabel = isPhone ? 'RECEIVE FILES FROM PC' : 'RECEIVE FILES FROM PHONE';

  const handleTriggerUpload = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      session.sendFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      session.sendFiles(e.dataTransfer.files);
    }
  };

  const incomingReadyCount = session.recentTransfers.filter(
    (t) => t.status === 'completed' && t.downloadUrl
  ).length;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-[#090D16] text-slate-100">
        {/* Top Bar (3-zone contract) */}
        <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#090D16]/95 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
            <a
              href="#top"
              className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
            >
              LOCALDROP
            </a>

            <nav
              aria-label="Primary Navigation"
              className="hidden items-center gap-6 text-sm font-medium text-slate-400 md:flex"
            >
              <a
                href="#dashboard"
                className="transition-colors hover:text-white whitespace-nowrap shrink-0"
              >
                Dashboard
              </a>
              <a
                href="#transfers"
                className="transition-colors hover:text-white whitespace-nowrap shrink-0"
              >
                Transfers
              </a>
              <a
                href="#connection"
                className="transition-colors hover:text-white whitespace-nowrap shrink-0"
              >
                Connection
              </a>
              <a
                href="#instructions"
                className="transition-colors hover:text-white whitespace-nowrap shrink-0"
              >
                Instructions
              </a>
            </nav>

            <div className="flex items-center shrink-0">
              <button
                type="button"
                onClick={() => setSetupOpen(true)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-700 bg-[#111827] px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:border-blue-500/60 hover:text-white whitespace-nowrap shrink-0"
              >
                <FolderCog className="h-4 w-4 text-blue-400" />
                Setup & Folder
              </button>
            </div>
          </div>
        </header>

        <main id="dashboard" className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
          {/* Device Perspective Toolbar */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl text-balance">
                Wireless Android to Windows File Transfer
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                Direct local Wi-Fi transfer at original quality · No cables, cloud, or internet required
              </p>
            </div>

            <div
              role="group"
              aria-label="Active Device Mode"
              className="inline-flex self-start rounded-xl border border-slate-800 bg-[#111827] p-1 shrink-0"
            >
              <button
                type="button"
                aria-pressed={session.role === 'phone'}
                onClick={() => session.setRole('phone')}
                className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  session.role === 'phone'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                Android Phone
              </button>
              <button
                type="button"
                aria-pressed={session.role === 'pc'}
                onClick={() => session.setRole('pc')}
                className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  session.role === 'pc'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Laptop className="h-3.5 w-3.5" />
                Windows PC
              </button>
            </div>
          </div>

          {/* Connected Devices */}
          <ConnectedDevicesBar
            role={session.role}
            connectionState={session.connectionState}
            connectionError={session.connectionError}
            networkInfo={session.networkInfo}
            devices={session.devices}
            onDisconnect={session.disconnect}
            onReconnect={session.reconnect}
            onDismissError={() => session.setConnectionError(null)}
          />

          {/* Primary Action Buttons (Focal Anchor) */}
          <section
            aria-label="File Transfer Actions"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-2xl transition-colors ${
              isDragging ? 'ring-2 ring-blue-500 ring-offset-4 ring-offset-[#090D16]' : ''
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              aria-label="Select files to transfer"
              accept="*/*"
              onChange={handleFileChange}
              className="hidden"
            />

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.99 }}
                transition={{ duration: 0.12 }}
                onClick={handleTriggerUpload}
                className="group flex min-h-[112px] items-center justify-between gap-4 rounded-2xl bg-blue-600 px-6 py-5 text-left text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                <div className="min-w-0">
                  <div className="text-base font-bold tracking-wide sm:text-lg">
                    {sendLabel}
                  </div>
                  <p className="mt-1 text-xs text-blue-100/90 sm:text-sm">
                    Select multiple videos, audio, photos, or documents · Original quality
                  </p>
                </div>
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/15">
                  <ArrowUpFromLine className="h-6 w-6" />
                </div>
              </motion.button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.99 }}
                transition={{ duration: 0.12 }}
                onClick={() => setReceiveOpen(true)}
                className="group flex min-h-[112px] items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-[#111827] px-6 py-5 text-left text-slate-100 transition-colors hover:border-blue-500/70 hover:bg-[#151E30] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <div className="min-w-0">
                  <div className="text-base font-bold tracking-wide text-white sm:text-lg">
                    {receiveLabel}
                  </div>
                  <p className="mt-1 text-xs text-slate-400 sm:text-sm">
                    {incomingReadyCount > 0
                      ? `${incomingReadyCount} file${incomingReadyCount === 1 ? '' : 's'} ready to save`
                      : 'Browse and save incoming files directly to your device'}
                  </p>
                </div>
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-[#0B1220] text-blue-400">
                  <ArrowDownToLine className="h-6 w-6" />
                </div>
              </motion.button>
            </div>

            <p className="mt-2.5 text-center text-xs text-slate-500">
              {isDragging
                ? 'Drop files here to stream immediately'
                : 'Drag and drop files onto this section on Windows or tap above to select'}
            </p>
          </section>

          {/* Transfer Progress & Recent Transfers */}
          <TransferList
            activeTransfers={session.activeTransfers}
            recentTransfers={session.recentTransfers}
            downloadStates={session.downloadStates}
            onCancel={session.cancelTransfer}
            onRetry={session.retryTransfer}
            onDelete={session.deleteTransfer}
            onClearHistory={session.clearHistory}
            onDownload={session.downloadFile}
          />

          {/* Easy Connection (IP, QR Code, Manual IP) */}
          <QrCodeCard
            networkInfo={session.networkInfo}
            targetBaseUrl={session.targetBaseUrl}
            onConnectManual={session.connectManualAddress}
          />

          {/* Connection Instructions */}
          <section
            id="instructions"
            aria-label="Connection Instructions"
            className="rounded-2xl border border-slate-800/90 bg-[#111827] p-6"
          >
            <div className="flex items-center gap-2.5">
              <Wifi className="h-4 w-4 text-blue-400" />
              <h2 className="text-base font-semibold text-slate-100">Connection Instructions</h2>
            </div>

            <div className="mt-5 grid grid-cols-1 divide-y divide-slate-800 md:grid-cols-3 md:divide-x md:divide-y-0">
              <div className="pb-4 md:pb-0 md:pr-6">
                <div className="text-xs font-semibold text-blue-400">01. Same Wi-Fi or Hotspot</div>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
                  Connect your Windows PC and Android phone to the same Wi-Fi router, or turn on your Android Phone Hotspot (mobile data off) and connect Windows to it.
                </p>
              </div>

              <div className="py-4 md:px-6 md:py-0">
                <div className="text-xs font-semibold text-blue-400">02. Scan QR or Type IP</div>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
                  Open Chrome on Android and scan the QR code above, or type the PC IP address and port (for example <span className="font-mono text-slate-100">192.168.1.42:3000</span>).
                </p>
              </div>

              <div className="pt-4 md:pl-6 md:pt-0">
                <div className="text-xs font-semibold text-blue-400">03. Stream Without Compression</div>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
                  Files stream directly over your local network in 64KB chunks. Large videos stay fast and keep your 4GB RAM Windows PC responsive.
                </p>
              </div>
            </div>
          </section>
        </main>

        <ReceiveFilesDrawer
          open={receiveOpen}
          role={session.role}
          transfers={session.transfers}
          downloadStates={session.downloadStates}
          downloadDir={session.networkInfo?.downloadDir}
          onDownload={session.downloadFile}
          onClose={() => setReceiveOpen(false)}
        />

        <SetupGuideModal
          open={setupOpen}
          networkInfo={session.networkInfo}
          targetBaseUrl={session.targetBaseUrl}
          onSaveSettings={session.updateSettings}
          onClose={() => setSetupOpen(false)}
        />
      </div>
    </MotionConfig>
  );
}
