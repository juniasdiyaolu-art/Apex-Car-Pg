import { Laptop, Link2Off, RefreshCw, Smartphone, WifiOff } from 'lucide-react';
import type { ConnectionState } from '../hooks/useLocalDropSession';
import type { ConnectedDevice, DeviceRole, NetworkInfo } from '../types/localdrop';
import { formatBytes } from '../utils/transferLogic';

interface ConnectedDevicesBarProps {
  role: DeviceRole;
  connectionState: ConnectionState;
  connectionError: string | null;
  networkInfo: NetworkInfo | null;
  devices: ConnectedDevice[];
  onDisconnect: () => void;
  onReconnect: () => void;
  onDismissError: () => void;
}

export function ConnectedDevicesBar({
  role,
  connectionState,
  connectionError,
  networkInfo,
  devices,
  onDisconnect,
  onReconnect,
  onDismissError,
}: ConnectedDevicesBarProps) {
  const pcDevices = devices.filter((d) => d.role === 'pc');
  const phoneDevices = devices.filter((d) => d.role === 'phone');
  const hasPc = pcDevices.length > 0 || Boolean(networkInfo);
  const hasPhone = phoneDevices.length > 0;
  const bothConnected = connectionState === 'connected' && pcDevices.length > 0 && phoneDevices.length > 0;
  const isWaiting = connectionState === 'waiting' || connectionState === 'connecting';

  const statusLabel =
    connectionState === 'disconnected'
      ? 'Disconnected'
      : connectionState === 'error'
        ? 'Connection failed'
        : isWaiting
          ? 'Connecting...'
          : bothConnected
            ? 'Both Devices Connected'
            : role === 'pc'
              ? 'PC Ready · Waiting for Android Phone'
              : 'Phone Connected · Waiting for PC Dashboard';

  const dotColor =
    connectionState === 'disconnected' || connectionState === 'error'
      ? 'bg-rose-400'
      : bothConnected
        ? 'bg-emerald-400'
        : 'bg-amber-400';

  const pcHostLabel = networkInfo
    ? `${networkInfo.hostname} · ${networkInfo.primaryIp}:${networkInfo.port}`
    : 'Detecting local address...';

  const phoneLabel = hasPhone
    ? phoneDevices.map((p) => `${p.name} (${p.ip})`).join(', ')
    : connectionState === 'disconnected'
      ? 'Disconnected'
      : 'Waiting for phone to scan QR or open URL';

  return (
    <section
      aria-label="Connected Devices"
      className="rounded-2xl border border-slate-800/90 bg-[#111827] p-5 sm:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5">
          <h2 className="text-sm font-semibold tracking-tight text-slate-200">
            Connected Devices
          </h2>
          <span className="hidden text-slate-600 sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="inline-flex items-center gap-2 text-sm font-medium text-slate-100">
            <span className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
            <span data-testid="connection-status-text">{statusLabel}</span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {connectionState !== 'disconnected' && connectionState !== 'error' ? (
            <button
              type="button"
              onClick={onDisconnect}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#0B1220] px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-rose-500/60 hover:text-rose-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 whitespace-nowrap shrink-0"
            >
              <Link2Off className="h-4 w-4" />
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={onReconnect}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-4 w-4" />
              Reconnect
            </button>
          )}
        </div>
      </div>

      {/* Dual-device live presence strip */}
      <div className="mt-4 grid grid-cols-1 divide-y divide-slate-800 rounded-xl border border-slate-800/90 bg-[#0B1220] sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <div className="flex items-start gap-3 p-3.5" data-testid="pc-device-status">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#111827] text-blue-400">
            <Laptop className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Windows PC {role === 'pc' ? '(This device)' : ''}
              </span>
              <span
                className={`text-xs font-medium ${
                  connectionState === 'disconnected'
                    ? 'text-slate-500'
                    : pcDevices.length > 0
                      ? 'text-emerald-400'
                      : hasPc
                        ? 'text-blue-400'
                        : 'text-amber-400'
                }`}
              >
                {connectionState === 'disconnected'
                  ? 'Offline'
                  : pcDevices.length > 0
                    ? 'Connected'
                    : hasPc
                      ? 'Host Ready'
                      : 'Waiting'}
              </span>
            </div>
            <div className="mt-0.5 truncate font-mono text-xs tabular-nums text-slate-300" data-testid="pc-address-label">
              {pcHostLabel}
            </div>
            {networkInfo?.freeSpaceBytes !== null && networkInfo?.freeSpaceBytes !== undefined && (
              <div className="mt-0.5 text-xs tabular-nums text-slate-500">
                {formatBytes(networkInfo.freeSpaceBytes)} free storage
              </div>
            )}
          </div>
        </div>

        <div className="flex items-start gap-3 p-3.5" data-testid="phone-device-status">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#111827] text-blue-400">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Android Phone {role === 'phone' ? '(This device)' : ''}
              </span>
              <span
                className={`text-xs font-medium ${
                  connectionState === 'disconnected'
                    ? 'text-slate-500'
                    : hasPhone
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                }`}
              >
                {connectionState === 'disconnected'
                  ? 'Offline'
                  : hasPhone
                    ? 'Connected'
                    : 'Waiting'}
              </span>
            </div>
            <div className="mt-0.5 truncate text-xs text-slate-300">
              {phoneLabel}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {hasPhone
                ? `${phoneDevices.length} active phone ${phoneDevices.length === 1 ? 'session' : 'sessions'}`
                : 'Scan QR code or open IP in Chrome'}
            </div>
          </div>
        </div>
      </div>

      {networkInfo && !networkInfo.sameNetwork && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200"
        >
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p>
            Phone and PC appear to be on different subnets ({networkInfo.clientIp} vs{' '}
            {networkInfo.primaryIp}). Connect both devices to the same Wi-Fi network or mobile hotspot.
          </p>
        </div>
      )}

      {connectionError && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200"
        >
          <span>{connectionError}</span>
          <button
            type="button"
            onClick={onDismissError}
            className="shrink-0 text-xs font-medium text-rose-300 underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}
    </section>
  );
}
