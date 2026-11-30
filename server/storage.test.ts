import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeFileSha256FromDisk,
  isAllowedDownloadDir,
  LocalDropStorage,
  resolveConfinedFilePath,
} from './storage';

test('isAllowedDownloadDir rejects empty and system roots', () => {
  assert.equal(isAllowedDownloadDir('').valid, false);
  assert.equal(isAllowedDownloadDir('/').valid, false);
  assert.equal(isAllowedDownloadDir('/etc/localdrop').valid, false);
  assert.equal(isAllowedDownloadDir('C:\\Windows\\Temp').valid, false);
  assert.equal(isAllowedDownloadDir('downloads/custom').valid, true);
});

test('resolveConfinedFilePath blocks traversal and keeps files inside baseDir', () => {
  const baseDir = path.resolve('/tmp/localdrop_test_dir');
  const safe = resolveConfinedFilePath(baseDir, '../../secret.txt');
  assert.equal(safe.startsWith(baseDir + path.sep), true);
  assert.equal(path.basename(safe), 'secret.txt');
});

test('LocalDropStorage reserves filenames across concurrent transfers and releases properly', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'localdrop-storage-test-'));
  try {
    const storage = new LocalDropStorage('Test-PC', tmpRoot);
    const first = storage.allocateDestinationFile('vacation_clip.mp4');
    const second = storage.allocateDestinationFile('vacation_clip.mp4');
    const third = storage.allocateDestinationFile('vacation_clip.mp4');

    assert.equal(first.finalName, 'vacation_clip.mp4');
    assert.equal(second.finalName, 'vacation_clip (1).mp4');
    assert.equal(third.finalName, 'vacation_clip (2).mp4');
    assert.notEqual(first.tempPath, second.tempPath);

    // Releasing first before disk commit allows it to be reused
    first.releaseReservation();
    const fourth = storage.allocateDestinationFile('vacation_clip.mp4');
    assert.equal(fourth.finalName, 'vacation_clip.mp4');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('computeFileSha256FromDisk matches exact SHA-256 of raw binary file on disk', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'localdrop-hash-test-'));
  try {
    const filePath = path.join(tmpRoot, 'sample.mp4');
    const raw = crypto.randomBytes(512 * 1024 + 313);
    const expected = crypto.createHash('sha256').update(raw).digest('hex');
    fs.writeFileSync(filePath, raw);

    const actual = await computeFileSha256FromDisk(filePath, 16 * 1024);
    assert.equal(actual, expected);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
