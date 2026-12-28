/* Shared by classic scripts and node:test. All coordinates use output pixels. */
(function () {
  'use strict';

  function dimension(input) {
    const value = Math.round(Number(input));
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid dimensions');
    return value;
  }

  // Rectangles can be passed straight to the nine-argument Canvas drawImage.
  function computeTargetDimensions(srcW, srcH, opts = {}) {
    const w = dimension(srcW), h = dimension(srcH);
    const original = opts.mode === 'original' || (!opts.mode && !opts.width && !opts.height);
    const width = original ? w : dimension(opts.width);
    const widthOnly = opts.fit === 'width' || opts.mode === 'width';
    const height = original ? h : widthOnly ? Math.max(1, Math.round(h * width / w)) : dimension(opts.height);
    const rect = {width, height, sx: 0, sy: 0, sw: w, sh: h, dx: 0, dy: 0, dw: width, dh: height};
    if (original || widthOnly) return rect;
    if (opts.fit === 'contain') {
      const scale = Math.min(width / w, height / h);
      rect.dw = w * scale;
      rect.dh = h * scale;
      rect.dx = (width - rect.dw) / 2;
      rect.dy = (height - rect.dh) / 2;
    } else {
      const scale = Math.max(width / w, height / h);
      rect.sw = width / scale;
      rect.sh = height / scale;
      rect.sx = (w - rect.sw) / 2;
      rect.sy = (h - rect.sh) / 2;
    }
    return rect;
  }

  // Bound length in UTF-8 bytes as well as UTF-16 code units for common filesystems.
  function safeStem(value) {
    const clean = String(value).normalize('NFC')
      .replace(/[\u0000-\u001f\u007f-\u009f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/g, '_')
      .replace(/^[\s.]+|[\s.]+$/g, '');
    let result = '', length = 0;
    for (const ch of clean) {
      const code = ch.codePointAt(0);
      length += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
      if (length > 200) break;
      result += ch;
    }
    result = result.replace(/[\s.]+$/g, '');
    if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(result)) result = '_' + result;
    return result || 'image';
  }

  // Zero-based queue index. Pass usedNames from the preceding rows (read-only).
  function formatOutputFilename(originalName, index, opts = {}, ext = 'jpg') {
    const suffix = String(ext).replace(/^\./, '').toLowerCase();
    if (!/^(jpe?g|png|webp)$/.test(suffix)) throw new RangeError('Unsupported extension');
    let stem;
    if (opts.mode === 'custom') {
      const start = Math.max(0, Math.trunc(Number(opts.start ?? 1)));
      const digits = Math.min(12, Math.max(1, Math.trunc(Number(opts.padding ?? 3))));
      if (!Number.isSafeInteger(start + index) || !Number.isInteger(index) || index < 0) {
        throw new RangeError('Invalid start number');
      }
      stem = safeStem(opts.prefix || 'SKU_') + String(start + index).padStart(digits, '0');
    } else {
      stem = safeStem(String(originalName).split(/[\\/]/).pop().replace(/\.[^.]*$/, ''));
    }
    const names = opts.usedNames;
    let candidate = stem + '.' + suffix, n = 1;
    while (names && (names.has(candidate) || names.has(candidate.toLowerCase()))) {
      candidate = stem + '_' + (++n) + '.' + suffix;
    }
    return candidate;
  }

  // Rotate this staggered grid around (width/2, height/2). The diagonal covers
  // every corner for any angle, including non-square outputs and extreme ratios.
  function computeTileGrid(width, height, spacing) {
    width = dimension(width);
    height = dimension(height);
    const step = dimension(spacing);
    const radius = Math.hypot(width, height) / 2;
    const columns = Math.ceil(radius / step);
    const vertical = step * 0.8;
    const rows = Math.ceil(radius / vertical);
    if ((2 * rows + 1) * (2 * columns + 1) > 250000) throw new RangeError('Too many marks');
    const grid = [];
    for (let j = -rows; j <= rows; j++) {
      const shift = Math.abs(j % 2) * 0.5;
      for (let i = -columns; i <= columns; i++) {
        grid.push({x: width / 2 + (i + shift) * step, y: height / 2 + j * vertical});
      }
    }
    return grid;
  }

  // Keep the exact bytes we measured. Never re-encode a winning candidate.
  // Accept Blob, Buffer, Uint8Array or a size number for deterministic tests.
  async function pickQualityForMaxBytes(encodeAtQuality, maxBytes, initialQuality = 0.9) {
    const limit = maxBytes == null ? Infinity : Number(maxBytes);
    const initial = Math.min(1, Math.max(0, Number(initialQuality)));
    if (!(limit > 0) || !Number.isFinite(initial)) throw new RangeError('Invalid target or quality');
    async function attempt(quality) {
      const blob = await encodeAtQuality(quality);
      const bytes = typeof blob === 'number' ? blob : blob?.size ?? blob?.byteLength;
      if (!Number.isFinite(bytes) || bytes < 1) throw new Error('Encoding failed');
      return {quality, blob, bytes, fits: bytes <= limit};
    }
    const first = await attempt(initial);
    if (first.fits || initial === 0) return first;
    let best = await attempt(0);
    if (!best.fits) return best.bytes < first.bytes ? best : first;
    let high = initial;
    for (let i = 0; i < 10; i++) {
      const candidate = await attempt((best.quality + high) / 2);
      if (candidate.fits) best = candidate;
      else high = candidate.quality;
    }
    return best;
  }

  const core = {computeTargetDimensions, formatOutputFilename, computeTileGrid, pickQualityForMaxBytes};
  if (typeof window !== 'undefined') window.ImageToolboxCore = core;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = core;
    module.exports.computeTargetDimensions = computeTargetDimensions;
    module.exports.formatOutputFilename = formatOutputFilename;
    module.exports.computeTileGrid = computeTileGrid;
    module.exports.pickQualityForMaxBytes = pickQualityForMaxBytes;
  }
})();
