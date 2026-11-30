import type { TransferRecord } from '../utils/transferLogic';

export type DeviceRole = 'phone' | 'pc';

export interface LanAddress {
  name: string;
  address: string;
  kind: 'wifi' | 'hotspot' | 'ethernet' | 'other';
}

export interface ConnectedDevice {
  id: string;
  role: DeviceRole;
  name: string;
  ip: string;
  connectedAt: number;
}

export interface NetworkInfo {
  hostname: string;
  primaryIp: string;
  hasLanIp?: boolean;
  addresses: LanAddress[];
  port: number;
  clientIp: string;
  sameNetwork: boolean;
  downloadDir: string;
  freeSpaceBytes: number | null;
  devices: ConnectedDevice[];
}

export interface DownloadState {
  status: 'downloading' | 'verifying' | 'error';
  progress: number;
  bytesReceived: number;
  totalBytes: number;
  error?: string;
}

export interface NativeSourceFile {
  name: string;
  content: string;
}

export interface NativeBundle {
  windows: NativeSourceFile[];
  android: NativeSourceFile[];
}

export type { TransferRecord };
