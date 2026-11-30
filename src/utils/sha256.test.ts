import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { hashFileSha256, StreamingSha256 } from './sha256';

test('StreamingSha256 matches Node crypto across empty, small, and multi-chunk binary data', () => {
  const cases = [
    Buffer.alloc(0),
    Buffer.from('abc', 'utf8'),
    Buffer.from('LocalDrop MP4 integrity check 1234567890', 'utf8'),
    crypto.randomBytes(64),
    crypto.randomBytes(65),
    crypto.randomBytes(2 * 1024 * 1024 + 137),
  ];

  for (const buf of cases) {
    const expected = crypto.createHash('sha256').update(buf).digest('hex');
    const hasher = new StreamingSha256();
    // Feed in irregular chunk sizes to verify internal buffering
    let offset = 0;
    const step = 17_321;
    while (offset < buf.length) {
      hasher.update(buf.subarray(offset, Math.min(buf.length, offset + step)));
      offset += step;
    }
    assert.equal(hasher.digestHex(), expected);
  }
});

test('hashFileSha256 computes exact SHA-256 on Blob in 1MB chunks', async () => {
  const raw = crypto.randomBytes(2_500_000);
  const expected = crypto.createHash('sha256').update(raw).digest('hex');
  const blob = new Blob([raw], { type: 'video/mp4' });

  let lastProgress = 0;
  const actual = await hashFileSha256(blob, {
    chunkSize: 512 * 1024,
    onProgress: (bytes) => {
      lastProgress = bytes;
    },
  });

  assert.equal(actual, expected);
  assert.equal(lastProgress, raw.length);
});
