import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FileCategory, TransferDirection, TransferRecord } from '../src/utils/transferLogic.ts';
import {
  categorizeFile,
  resolveUniqueFilename,
  sanitizeFilename,
} from '../src/utils/transferLogic.ts';

export interface ServerConfig {
  downloadDir: string;
  pcName: string;
}

const DEFAULT_ROOT = path.resolve(process.cwd(), 'localdrop_data');
const DEFAULT_DOWNLOADS = path.join(DEFAULT_ROOT, 'downloads');
const MANIFEST_PATH = path.join(DEFAULT_ROOT, 'transfers_manifest.json');
const CONFIG_PATH = path.join(DEFAULT_ROOT, 'server_config.json');

const FORBIDDEN_SYSTEM_PREFIXES = [
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/proc',
  '/root',
  '/sbin',
  '/sys',
  '/usr',
  '/var',
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
];

export function ensureDirSync(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function isAllowedDownloadDir(candidatePath: string): { valid: boolean; resolved: string; error?: string } {
  const trimmed = candidatePath.trim();
  if (!trimmed) {
    return { valid: false, resolved: '', error: 'Download folder path cannot be empty.' };
  }

  const isWindowsAbs = /^[a-zA-Z]:[\\/]/.test(trimmed);
  const normalizedInputLower = trimmed.replace(/\//g, '\\').toLowerCase();
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    const pLower = prefix.toLowerCase();
    if (pLower.includes(':')) {
      if (normalizedInputLower === pLower || normalizedInputLower.startsWith(pLower + '\\')) {
        return { valid: false, resolved: trimmed, error: 'Cannot save files inside protected system folders.' };
      }
    }
  }

  // Allow relative subfolder under DEFAULT_ROOT or explicit safe absolute user folder
  const resolved =
    path.isAbsolute(trimmed) || isWindowsAbs
      ? path.resolve(trimmed)
      : path.resolve(DEFAULT_ROOT, trimmed);

  if (resolved === path.parse(resolved).root || /^[a-zA-Z]:[\\/]?$/.test(trimmed)) {
    return { valid: false, resolved, error: 'Cannot use a drive or filesystem root directly.' };
  }

  const normalizedLower = resolved.toLowerCase();
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    const pLower = prefix.toLowerCase();
    if (normalizedLower === pLower || normalizedLower.startsWith(pLower + path.sep)) {
      return { valid: false, resolved, error: 'Cannot save files inside protected system folders.' };
    }
  }

  return { valid: true, resolved };
}

export function resolveConfinedFilePath(baseDir: string, filename: string): string {
  const safeName = sanitizeFilename(filename);
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, safeName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Blocked unsafe file path outside download directory.');
  }
  return resolvedTarget;
}

export function getFreeDiskSpaceBytes(targetDir: string): number | null {
  try {
    ensureDirSync(targetDir);
    const stats = fs.statfsSync(targetDir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export function computeFileSha256FromDisk(filePath: string, chunkSize = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: chunkSize });
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(chunk);
    });
    stream.on('end', () => {
      resolve(hash.digest('hex'));
    });
    stream.on('error', (err) => {
      reject(err);
    });
  });
}

export interface StoredFileEntry {
  id: string;
  filename: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  category: FileCategory;
  direction: TransferDirection;
  status: TransferRecord['status'];
  progress: number;
  bytesTransferred: number;
  speedBps: number;
  startedAt: number;
  completedAt?: number;
  errorMessage?: string;
  sha256?: string;
  expectedSha256?: string;
  integrityVerified?: boolean;
  savedFolder: string;
  filePath?: string;
  delivered?: boolean;
}

export class LocalDropStorage {
  private readonly dataRoot: string;
  private readonly defaultDownloads: string;
  private readonly manifestPath: string;
  private readonly configPath: string;
  private config: ServerConfig;
  private records: Map<string, StoredFileEntry> = new Map();
  private reservedPaths: Set<string> = new Set();

  constructor(defaultPcName: string, dataRoot = DEFAULT_ROOT) {
    this.dataRoot = path.resolve(dataRoot);
    this.defaultDownloads = path.join(this.dataRoot, 'downloads');
    this.manifestPath = path.join(this.dataRoot, 'transfers_manifest.json');
    this.configPath = path.join(this.dataRoot, 'server_config.json');
    ensureDirSync(this.dataRoot);
    this.config = this.loadConfig(defaultPcName);
    ensureDirSync(this.config.downloadDir);
    this.loadManifest();
  }

  private loadConfig(defaultPcName: string): ServerConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<ServerConfig>;
        if (parsed.downloadDir) {
          const check = isAllowedDownloadDir(parsed.downloadDir);
          if (check.valid) {
            return {
              downloadDir: check.resolved,
              pcName: (parsed.pcName || defaultPcName).trim() || defaultPcName,
            };
          }
        }
      }
    } catch {
      // Fall back to defaults
    }
    return {
      downloadDir: this.defaultDownloads,
      pcName: defaultPcName,
    };
  }

  private saveConfig(): void {
    ensureDirSync(this.dataRoot);
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
  }

  private loadManifest(): void {
    try {
      if (!fs.existsSync(this.manifestPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.manifestPath, 'utf-8')) as StoredFileEntry[];
      if (!Array.isArray(raw)) return;
      for (const item of raw) {
        if (item && typeof item.id === 'string') {
          // If server restarted mid-transfer, mark stale transferring items as failed
          if (item.status === 'transferring' || item.status === 'queued') {
            item.status = 'failed';
            item.errorMessage = 'Transfer interrupted because the server stopped.';
          }
          this.records.set(item.id, item);
        }
      }
    } catch {
      // Ignore corrupt manifest
    }
  }

  private persistManifest(): void {
    try {
      ensureDirSync(this.dataRoot);
      const list = Array.from(this.records.values())
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, 200);
      fs.writeFileSync(this.manifestPath, JSON.stringify(list, null, 2), 'utf-8');
    } catch {
      // Non-fatal
    }
  }

  public getConfig(): ServerConfig {
    return { ...this.config };
  }

  public updateConfig(updates: { downloadDir?: string; pcName?: string }): { ok: boolean; error?: string; config: ServerConfig } {
    let nextDir = this.config.downloadDir;
    let nextName = this.config.pcName;

    if (typeof updates.downloadDir === 'string') {
      const check = isAllowedDownloadDir(updates.downloadDir);
      if (!check.valid) {
        return { ok: false, error: check.error, config: this.getConfig() };
      }
      try {
        ensureDirSync(check.resolved);
        fs.accessSync(check.resolved, fs.constants.W_OK);
        nextDir = check.resolved;
      } catch {
        return {
          ok: false,
          error: 'Selected folder is not writable. Choose a folder inside your user directory.',
          config: this.getConfig(),
        };
      }
    }

    if (typeof updates.pcName === 'string') {
      const trimmed = updates.pcName.trim().slice(0, 48);
      if (!trimmed) {
        return { ok: false, error: 'PC name cannot be empty.', config: this.getConfig() };
      }
      nextName = trimmed;
    }

    this.config = { downloadDir: nextDir, pcName: nextName };
    this.saveConfig();
    return { ok: true, config: this.getConfig() };
  }

  public allocateDestinationFile(originalName: string): {
    finalName: string;
    finalPath: string;
    tempPath: string;
    downloadDir: string;
    releaseReservation: () => void;
  } {
    const dir = path.resolve(this.config.downloadDir);
    ensureDirSync(dir);
    const existingOnDisk = fs.readdirSync(dir);
    const reservedInDir: string[] = [];
    for (const reserved of this.reservedPaths) {
      if (path.dirname(reserved).toLowerCase() === dir.toLowerCase()) {
        reservedInDir.push(path.basename(reserved));
      }
    }
    const finalName = resolveUniqueFilename(originalName, [...existingOnDisk, ...reservedInDir]);
    const finalPath = resolveConfinedFilePath(dir, finalName);
    const reservationKey = finalPath.toLowerCase();
    this.reservedPaths.add(reservationKey);
    const tempPath = resolveConfinedFilePath(dir, `.localdrop_${crypto.randomUUID()}.part`);
    return {
      finalName,
      finalPath,
      tempPath,
      downloadDir: dir,
      releaseReservation: () => {
        this.reservedPaths.delete(reservationKey);
      },
    };
  }

  public upsertRecord(entry: StoredFileEntry, persist = true): StoredFileEntry {
    this.records.set(entry.id, entry);
    if (persist) {
      this.persistManifest();
    }
    return entry;
  }

  public getRecord(id: string): StoredFileEntry | undefined {
    return this.records.get(id);
  }

  public listRecords(): TransferRecord[] {
    return Array.from(this.records.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((entry) => this.toPublicRecord(entry));
  }

  public toPublicRecord(entry: StoredFileEntry): TransferRecord {
    const fileAvailable = Boolean(entry.filePath && fs.existsSync(entry.filePath));
    return {
      id: entry.id,
      filename: entry.filename,
      originalName: entry.originalName,
      sizeBytes: entry.sizeBytes,
      mimeType: entry.mimeType,
      category: entry.category || categorizeFile(entry.filename, entry.mimeType),
      direction: entry.direction,
      status: entry.status,
      progress: entry.progress,
      bytesTransferred: entry.bytesTransferred,
      speedBps: entry.speedBps,
      startedAt: entry.startedAt,
      completedAt: entry.completedAt,
      errorMessage: entry.errorMessage,
      savedFolder: entry.savedFolder,
      delivered: entry.delivered,
      sha256: entry.sha256,
      expectedSha256: entry.expectedSha256,
      integrityVerified: entry.integrityVerified,
      downloadUrl:
        entry.status === 'completed' && fileAvailable
          ? `/api/files/${encodeURIComponent(entry.id)}/download`
          : undefined,
    };
  }

  public clearCompletedAndFailed(): number {
    let removed = 0;
    for (const [id, entry] of this.records.entries()) {
      if (entry.status !== 'transferring' && entry.status !== 'queued') {
        this.records.delete(id);
        removed += 1;
      }
    }
    this.persistManifest();
    return removed;
  }

  public deleteRecord(id: string): boolean {
    const entry = this.records.get(id);
    if (!entry) return false;
    if (entry.filePath && fs.existsSync(entry.filePath)) {
      const resolvedBase = path.resolve(entry.savedFolder || this.config.downloadDir);
      const resolvedTarget = path.resolve(entry.filePath);
      if (resolvedTarget.startsWith(resolvedBase + path.sep)) {
        try {
          fs.unlinkSync(resolvedTarget);
        } catch {
          // Ignore file removal error if already gone
        }
      }
    }
    this.records.delete(id);
    this.persistManifest();
    return true;
  }

  public getDownloadableFile(id: string): { entry: StoredFileEntry; filePath: string; size: number } | null {
    const entry = this.records.get(id);
    if (!entry || entry.status !== 'completed' || !entry.filePath) return null;
    const baseDir = path.resolve(entry.savedFolder || this.config.downloadDir);
    const resolvedTarget = path.resolve(entry.filePath);
    if (!resolvedTarget.startsWith(baseDir + path.sep)) {
      return null;
    }
    if (!fs.existsSync(resolvedTarget)) {
      return null;
    }
    const stat = fs.statSync(resolvedTarget);
    if (!stat.isFile()) return null;
    return { entry, filePath: resolvedTarget, size: stat.size };
  }
}
