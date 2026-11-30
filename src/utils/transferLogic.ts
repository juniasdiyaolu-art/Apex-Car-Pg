export type FileCategory = 'video' | 'audio' | 'image' | 'document' | 'archive' | 'other';

export type TransferDirection = 'phone-to-pc' | 'pc-to-phone';

export type TransferStatus = 'queued' | 'transferring' | 'completed' | 'failed' | 'cancelled';

export interface TransferRecord {
  id: string;
  filename: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  category: FileCategory;
  direction: TransferDirection;
  status: TransferStatus;
  progress: number;
  bytesTransferred: number;
  speedBps: number;
  startedAt: number;
  completedAt?: number;
  errorMessage?: string;
  downloadUrl?: string;
  savedFolder?: string;
  deliveryStage?: 'hashing' | 'uploading' | 'verifying' | 'downloading';
  delivered?: boolean;
  sha256?: string;
  expectedSha256?: string;
  integrityVerified?: boolean;
}

export interface FileValidationResult {
  valid: boolean;
  category: FileCategory;
  error?: string;
}

export interface IpValidationResult {
  valid: boolean;
  host: string;
  port: number;
  normalizedUrl: string;
  error?: string;
}

const VIDEO_EXTS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', '3gp', 'ts']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'raw', 'dng', 'svg']);
const DOC_EXTS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'md', 'json', 'xml', 'rtf', 'odt', 'epub',
]);
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'apk']);
const BLOCKED_EXECUTABLE_EXTS = new Set(['bat', 'cmd', 'vbs', 'ps1', 'scr', 'pif', 'msi']);

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0.0 MB/s';
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEta(remainingBytes: number, bytesPerSecond: number): string {
  if (!Number.isFinite(remainingBytes) || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0 || remainingBytes <= 0) {
    return '—';
  }
  const seconds = Math.ceil(remainingBytes / bytesPerSecond);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remSeconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function computeTransferStats(
  loadedBytes: number,
  totalBytes: number,
  elapsedMs: number
): { percentage: number; speedBps: number; etaSeconds: number | null } {
  const safeLoaded = Math.max(0, Number.isFinite(loadedBytes) ? loadedBytes : 0);
  const safeTotal = Math.max(0, Number.isFinite(totalBytes) ? totalBytes : 0);
  const percentage =
    safeTotal > 0 ? Math.min(100, Math.max(0, Math.round((safeLoaded / safeTotal) * 100))) : 0;
  const safeElapsed = Math.max(1, Number.isFinite(elapsedMs) ? elapsedMs : 1);
  const speedBps = safeLoaded > 0 ? (safeLoaded / safeElapsed) * 1000 : 0;
  const remaining = Math.max(0, safeTotal - safeLoaded);
  const etaSeconds = speedBps > 0 && remaining > 0 ? Math.ceil(remaining / speedBps) : null;
  return { percentage, speedBps, etaSeconds };
}

export function getExtension(filename: string): string {
  const clean = filename.trim();
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === clean.length - 1) return '';
  return clean.slice(dotIdx + 1).toLowerCase();
}

export function categorizeFile(filename: string, mimeType = ''): FileCategory {
  const ext = getExtension(filename);
  const mime = mimeType.toLowerCase();

  if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) return 'video';
  if (AUDIO_EXTS.has(ext) || mime.startsWith('audio/')) return 'audio';
  if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) return 'image';
  if (DOC_EXTS.has(ext) || mime.startsWith('text/') || mime === 'application/pdf') return 'document';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  return 'other';
}

export function validateFileForTransfer(
  file: { name: string; size: number; type?: string },
  availableStorageBytes?: number
): FileValidationResult {
  const trimmedName = (file.name || '').trim();
  if (!trimmedName) {
    return { valid: false, category: 'other', error: 'File name is missing or invalid.' };
  }

  const ext = getExtension(trimmedName);
  if (BLOCKED_EXECUTABLE_EXTS.has(ext)) {
    return {
      valid: false,
      category: 'other',
      error: `Unsupported file type (.${ext}). Windows script/installer binaries are blocked for safety.`,
    };
  }

  if (!Number.isFinite(file.size) || file.size < 0) {
    return { valid: false, category: 'other', error: 'File size could not be read.' };
  }

  if (
    typeof availableStorageBytes === 'number' &&
    Number.isFinite(availableStorageBytes) &&
    availableStorageBytes >= 0 &&
    file.size > availableStorageBytes
  ) {
    return {
      valid: false,
      category: categorizeFile(trimmedName, file.type),
      error: `Insufficient storage on destination (${formatBytes(availableStorageBytes)} free, need ${formatBytes(file.size)}).`,
    };
  }

  return {
    valid: true,
    category: categorizeFile(trimmedName, file.type),
  };
}

export function sanitizeFilename(rawName: string): string {
  const baseOnly = (rawName || 'file')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || 'file';

  // Remove control chars and Windows forbidden filename characters
  let cleaned = baseOnly
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();

  if (!cleaned) cleaned = 'transferred_file';

  const dotIdx = cleaned.lastIndexOf('.');
  const stem = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx) : '';

  const safeStem = WINDOWS_RESERVED_NAMES.has(stem.toUpperCase()) ? `${stem}_file` : stem;
  const maxStemLen = Math.max(1, 180 - ext.length);
  return `${safeStem.slice(0, maxStemLen)}${ext}`;
}

export function resolveUniqueFilename(filename: string, existingNames: Iterable<string>): string {
  const existingSet = new Set(Array.from(existingNames, (n) => n.toLowerCase()));
  const safe = sanitizeFilename(filename);
  if (!existingSet.has(safe.toLowerCase())) {
    return safe;
  }

  const dotIdx = safe.lastIndexOf('.');
  const stem = dotIdx > 0 ? safe.slice(0, dotIdx) : safe;
  const ext = dotIdx > 0 ? safe.slice(dotIdx) : '';

  let counter = 1;
  while (counter < 10000) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!existingSet.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
  return `${stem}_${Date.now()}${ext}`;
}

export function isValidIPv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    return num >= 0 && num <= 255;
  });
}

export function isPrivateLanIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/, '').trim();
  if (!isValidIPv4(clean)) return false;
  const [a, b] = clean.split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 127) return true;
  return false;
}

export function areOnSameSubnet(ipA: string, ipB: string): boolean {
  const cleanA = ipA.replace(/^::ffff:/, '').trim();
  const cleanB = ipB.replace(/^::ffff:/, '').trim();
  if (!isValidIPv4(cleanA) || !isValidIPv4(cleanB)) return false;
  if (cleanA === '127.0.0.1' || cleanB === '127.0.0.1') return true;
  const partsA = cleanA.split('.');
  const partsB = cleanB.split('.');
  return partsA[0] === partsB[0] && partsA[1] === partsB[1] && partsA[2] === partsB[2];
}

export function validateManualEndpoint(input: string, defaultPort = 3000): IpValidationResult {
  let raw = input.trim();
  if (!raw) {
    return {
      valid: false,
      host: '',
      port: defaultPort,
      normalizedUrl: '',
      error: 'Enter the IP address shown on your Windows PC (for example, 192.168.1.42:3000).',
    };
  }

  let protocol = 'http';
  let hadExplicitProtocol = false;
  if (/^https?:\/\//i.test(raw)) {
    const match = raw.match(/^(https?):\/\/(.*)$/i);
    if (match) {
      protocol = match[1].toLowerCase();
      raw = match[2];
      hadExplicitProtocol = true;
    }
  }

  raw = raw.split('/')[0].trim();
  const colonIdx = raw.lastIndexOf(':');
  let host = raw;
  let port = protocol === 'https' ? 443 : defaultPort;
  let hadExplicitPort = false;

  if (colonIdx !== -1) {
    hadExplicitPort = true;
    host = raw.slice(0, colonIdx).trim();
    const portStr = raw.slice(colonIdx + 1).trim();
    if (!/^\d+$/.test(portStr)) {
      return {
        valid: false,
        host,
        port: defaultPort,
        normalizedUrl: '',
        error: 'Port must be a number between 1 and 65535.',
      };
    }
    port = Number(portStr);
    if (port < 1 || port > 65535) {
      return {
        valid: false,
        host,
        port,
        normalizedUrl: '',
        error: 'Port must be between 1 and 65535.',
      };
    }
  }

  const isHostValid =
    host === 'localhost' ||
    isValidIPv4(host) ||
    /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9-]+)*$/.test(host);

  // Reject partial numeric IPv4 like "192.168.1"
  const looksNumericDots = /^[\d.]+$/.test(host);
  if (!isHostValid || (looksNumericDots && !isValidIPv4(host))) {
    return {
      valid: false,
      host,
      port,
      normalizedUrl: '',
      error: 'Invalid IP address. Use a local IPv4 address like 192.168.1.42:3000.',
    };
  }

  const omitPort = protocol === 'https' && hadExplicitProtocol && !hadExplicitPort;
  return {
    valid: true,
    host,
    port,
    normalizedUrl: omitPort ? `${protocol}://${host}` : `${protocol}://${host}:${port}`,
  };
}
