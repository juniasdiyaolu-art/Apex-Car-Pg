import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areOnSameSubnet,
  categorizeFile,
  computeTransferStats,
  formatBytes,
  formatEta,
  formatSpeed,
  isPrivateLanIp,
  isValidIPv4,
  resolveUniqueFilename,
  sanitizeFilename,
  validateFileForTransfer,
  validateManualEndpoint,
} from './transferLogic';

test('formatBytes formats B, KB, MB, and GB accurately', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(15 * 1024 * 1024), '15.0 MB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.50 GB');
});

test('formatSpeed and formatEta handle edge cases cleanly', () => {
  assert.equal(formatSpeed(0), '0.0 MB/s');
  assert.equal(formatSpeed(500 * 1024), '500.0 KB/s');
  assert.equal(formatSpeed(12.5 * 1024 * 1024), '12.5 MB/s');
  assert.equal(formatEta(1000, 0), '—');
  assert.equal(formatEta(100 * 1024 * 1024, 10 * 1024 * 1024), '10s');
  assert.equal(formatEta(750 * 1024 * 1024, 10 * 1024 * 1024), '1m 15s');
});

test('computeTransferStats calculates bounded percentage and speed', () => {
  const stats = computeTransferStats(50_000_000, 100_000_000, 2000);
  assert.equal(stats.percentage, 50);
  assert.equal(stats.speedBps, 25_000_000);
  assert.equal(stats.etaSeconds, 2);

  const clamped = computeTransferStats(150, 100, 500);
  assert.equal(clamped.percentage, 100);
});

test('sanitizeFilename prevents path traversal and Windows reserved names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('..\\..\\Windows\\System32\\cmd.txt'), 'cmd.txt');
  assert.equal(sanitizeFilename('CON.txt'), 'CON_file.txt');
  assert.equal(sanitizeFilename('my:video*clip?.mp4'), 'my_video_clip_.mp4');
});

test('resolveUniqueFilename increments duplicate filenames', () => {
  const existing = ['vacation.mp4', 'vacation (1).mp4', 'Report.PDF'];
  assert.equal(resolveUniqueFilename('vacation.mp4', existing), 'vacation (2).mp4');
  assert.equal(resolveUniqueFilename('report.pdf', existing), 'report (1).pdf');
  assert.equal(resolveUniqueFilename('unique.mp3', existing), 'unique.mp3');
});

test('categorizeFile and validateFileForTransfer classify media and block unsafe scripts', () => {
  assert.equal(categorizeFile('clip.mp4'), 'video');
  assert.equal(categorizeFile('song.flac'), 'audio');
  assert.equal(categorizeFile('photo.heic'), 'image');
  assert.equal(categorizeFile('notes.pdf'), 'document');

  const validVideo = validateFileForTransfer({ name: '4k_video.mp4', size: 1024 * 1024 }, 50 * 1024 * 1024);
  assert.equal(validVideo.valid, true);
  assert.equal(validVideo.category, 'video');

  const lowStorage = validateFileForTransfer({ name: 'large.mkv', size: 500_000 }, 100_000);
  assert.equal(lowStorage.valid, false);
  assert.match(lowStorage.error || '', /Insufficient storage/);

  const blocked = validateFileForTransfer({ name: 'payload.bat', size: 120 });
  assert.equal(blocked.valid, false);
  assert.match(blocked.error || '', /Unsupported file type/);
});

test('IP validation and subnet detection work for local Wi-Fi and hotspot', () => {
  assert.equal(isValidIPv4('192.168.43.1'), true);
  assert.equal(isValidIPv4('192.168.1'), false);
  assert.equal(isValidIPv4('999.1.1.1'), false);
  assert.equal(isPrivateLanIp('192.168.1.42'), true);
  assert.equal(isPrivateLanIp('8.8.8.8'), false);
  assert.equal(areOnSameSubnet('192.168.43.10', '192.168.43.1'), true);
  assert.equal(areOnSameSubnet('192.168.1.10', '192.168.43.1'), false);

  const ok = validateManualEndpoint('192.168.1.25:3000');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedUrl, 'http://192.168.1.25:3000');

  const okHttps = validateManualEndpoint('https://demo.localdrop.app');
  assert.equal(okHttps.valid, true);
  assert.equal(okHttps.normalizedUrl, 'https://demo.localdrop.app');

  const badIp = validateManualEndpoint('192.168.1');
  assert.equal(badIp.valid, false);

  const badPort = validateManualEndpoint('192.168.1.25:99999');
  assert.equal(badPort.valid, false);
});
