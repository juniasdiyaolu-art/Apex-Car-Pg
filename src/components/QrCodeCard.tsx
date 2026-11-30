import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Link2, QrCode, Wifi } from 'lucide-react';
import type { NetworkInfo } from '../types/localdrop';
import { isPrivateLanIp } from '../utils/transferLogic';

interface QrCodeCardProps {
  networkInfo: NetworkInfo | null;
  targetBaseUrl: string;
  onConnectManual: (address: string) => Promise<{ ok: boolean; error?: string }>;
}

function copyTextReliably(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function QrCodeCard({ networkInfo, targetBaseUrl, onConnectManual }: QrCodeCardProps) {
  const [qrSvg, setQrSvg] = useState<string>('');
  const [copiedIp, setCopiedIp] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [selectedIp, setSelectedIp] = useState<string | null>(null);
  const [manualIp, setManualIp] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualSuccess, setManualSuccess] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);

  const realLanAddresses = useMemo(
    () =>
      (networkInfo?.addresses || []).filter(
        (a) => a.address !== '127.0.0.1' && !a.address.startsWith('169.254.')
      ),
    [networkInfo?.addresses]
  );

  const activeLanIp = useMemo(() => {
    if (selectedIp && realLanAddresses.some((a) => a.address === selectedIp)) {
      return selectedIp;
    }
    if (
      networkInfo?.primaryIp &&
      networkInfo.primaryIp !== '127.0.0.1' &&
      !networkInfo.primaryIp.startsWith('169.254.')
    ) {
      return networkInfo.primaryIp;
    }
    return realLanAddresses[0]?.address || null;
  }, [selectedIp, realLanAddresses, networkInfo?.primaryIp]);

  const currentHostIsRemote =
    typeof window !== 'undefined' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1' &&
    !isPrivateLanIp(window.location.hostname);

  const qrTarget = useMemo(() => {
    if (activeLanIp && networkInfo) {
      return `http://${activeLanIp}:${networkInfo.port}/?device=phone`;
    }
    if (currentHostIsRemote && typeof window !== 'undefined') {
      return `${window.location.origin}/?device=phone`;
    }
    if (networkInfo) {
      return `http://${networkInfo.primaryIp}:${networkInfo.port}/?device=phone`;
    }
    return `${targetBaseUrl}/?device=phone`;
  }, [activeLanIp, networkInfo, currentHostIsRemote, targetBaseUrl]);

  const displayAddress = useMemo(() => {
    if (activeLanIp && networkInfo) {
      return `${activeLanIp}:${networkInfo.port}`;
    }
    if (currentHostIsRemote && typeof window !== 'undefined') {
      return window.location.host;
    }
    if (networkInfo) {
      return `${networkInfo.primaryIp}:${networkInfo.port}`;
    }
    return targetBaseUrl.replace(/^https?:\/\//, '');
  }, [activeLanIp, networkInfo, currentHostIsRemote, targetBaseUrl]);

  useEffect(() => {
    let mounted = true;
    QRCode.toString(qrTarget, {
      type: 'svg',
      margin: 2,
      width: 176,
      color: {
        dark: '#F8FAFC',
        light: '#0B1220',
      },
    })
      .then((svg) => {
        if (mounted) setQrSvg(svg);
      })
      .catch(() => {
        if (mounted) setQrSvg('');
      });

    return () => {
      mounted = false;
    };
  }, [qrTarget]);

  const handleCopyIp = async () => {
    const ok = await copyTextReliably(displayAddress);
    if (ok) {
      setCopiedIp(true);
      window.setTimeout(() => setCopiedIp(false), 1800);
    }
  };

  const handleCopyUrl = async () => {
    const ok = await copyTextReliably(qrTarget);
    if (ok) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    setManualSuccess(null);
    setIsConnecting(true);
    const result = await onConnectManual(manualIp);
    setIsConnecting(false);
    if (!result.ok) {
      setManualError(result.error || 'Failed to connect.');
    } else {
      setManualSuccess(`Connected to ${manualIp.trim()}`);
    }
  };

  return (
    <section
      id="connection"
      aria-label="Wireless Pairing and Manual IP"
      className="rounded-2xl border border-slate-800/90 bg-[#111827] p-6"
    >
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex-1 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Easy Wireless Connection</h2>
            <p className="mt-1 text-sm text-slate-400">
              Scan the QR code from your Android phone or enter the local IP address manually. No internet required on local Wi-Fi.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-[#0B1220] px-4 py-3">
            <Wifi className="h-4 w-4 shrink-0 text-blue-400" />
            <div className="min-w-0 flex-1">
              <div className="text-xs text-slate-400">
                {activeLanIp ? 'Local PC Address' : currentHostIsRemote ? 'Active Pairing Address' : 'Local PC Address'}
              </div>
              <div className="truncate font-mono text-base font-semibold tabular-nums text-white" data-testid="local-ip-display">
                {displayAddress}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyIp}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-blue-500/60 hover:text-white whitespace-nowrap shrink-0"
            >
              {copiedIp ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedIp ? 'Copied' : 'Copy IP'}
            </button>
          </div>

          {realLanAddresses.length > 1 && networkInfo && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>Select interface:</span>
              {realLanAddresses.map((a) => {
                const isActive = a.address === activeLanIp;
                return (
                  <button
                    key={a.address}
                    type="button"
                    onClick={() => setSelectedIp(a.address)}
                    className={`rounded-lg border px-2.5 py-1 font-mono text-xs transition-colors ${
                      isActive
                        ? 'border-blue-500 bg-blue-600/20 text-blue-300'
                        : 'border-slate-800 bg-[#0B1220] text-slate-300 hover:border-slate-700 hover:text-white'
                    }`}
                  >
                    {a.address}:{networkInfo.port} ({a.kind})
                  </button>
                );
              })}
            </div>
          )}

          {!activeLanIp && currentHostIsRemote && (
            <p className="text-xs text-slate-400">
              Cloud preview mode detected — QR code points to this active host URL so your phone can connect directly. When running on Windows via <span className="font-mono text-slate-300">start_windows.bat</span>, your local Wi-Fi IP (<span className="font-mono text-slate-300">192.168.x.x:3000</span>) appears automatically.
            </p>
          )}

          <form onSubmit={handleManualSubmit} className="space-y-2.5 pt-1">
            <label htmlFor="manual-ip-input" className="block text-xs font-medium text-slate-300">
              Manual IP Entry (if QR scanning is unavailable)
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="manual-ip-input"
                type="text"
                value={manualIp}
                onChange={(e) => {
                  setManualIp(e.target.value);
                  if (manualError) setManualError(null);
                  if (manualSuccess) setManualSuccess(null);
                }}
                placeholder="192.168.1.42:3000"
                className="min-h-[44px] flex-1 rounded-xl border border-slate-700 bg-[#0B1220] px-3.5 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
              <button
                type="submit"
                disabled={isConnecting}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-blue-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {isConnecting ? 'Checking...' : 'Connect IP'}
              </button>
            </div>
            {manualError && (
              <p role="alert" className="text-xs text-rose-400" data-testid="manual-ip-error">
                {manualError}
              </p>
            )}
            {manualSuccess && (
              <p className="text-xs text-emerald-400" data-testid="manual-ip-success">
                {manualSuccess}
              </p>
            )}
          </form>
        </div>

        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#0B1220] p-4 lg:w-56 shrink-0">
          {qrSvg ? (
            <div
              className="overflow-hidden rounded-lg"
              role="img"
              aria-label={`QR code for ${displayAddress}`}
              data-testid="qr-svg-container"
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
          ) : (
            <div className="flex h-44 w-44 items-center justify-center text-slate-500">
              <QrCode className="h-12 w-12" />
            </div>
          )}
          <span className="mt-2.5 text-center text-xs text-slate-400">
            Point Android camera or QR scanner here
          </span>
          <div
            className="mt-1.5 max-w-full truncate font-mono text-[11px] text-slate-500"
            title={qrTarget}
            data-testid="qr-target-url"
          >
            {qrTarget}
          </div>
          <button
            type="button"
            onClick={handleCopyUrl}
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-blue-500/60 hover:text-white"
          >
            {copiedUrl ? <Check className="h-3 w-3 text-emerald-400" /> : <Link2 className="h-3 w-3" />}
            {copiedUrl ? 'QR Link Copied' : 'Copy QR Link'}
          </button>
        </div>
      </div>
    </section>
  );
}
