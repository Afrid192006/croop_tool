(function (global) {
  'use strict';

  var FORMAT_META = {
    png:  { ext: 'png',  mime: 'image/png',  lossy: false, alpha: true,  label: 'PNG' },
    jpg:  { ext: 'jpg',  mime: 'image/jpeg', lossy: true,  alpha: false, label: 'JPG' },
    jpeg: { ext: 'jpeg', mime: 'image/jpeg', lossy: true,  alpha: false, label: 'JPEG' },
    webp: { ext: 'webp', mime: 'image/webp', lossy: true,  alpha: true,  label: 'WebP' },
    bmp:  { ext: 'bmp',  mime: 'image/bmp',  lossy: false, alpha: false, label: 'BMP' }
  };

  var SUPPORTED_FORMATS = ['png', 'jpg', 'jpeg', 'webp', 'bmp'];

  function normalizeFormat(value) {
    if (!value) return null;
    var key = String(value).trim().replace(/^\.+/, '').toLowerCase();
    return FORMAT_META[key] ? key : null;
  }

  function extensionForFormat(format) {
    var norm = normalizeFormat(format) || 'png';
    return FORMAT_META[norm].ext;
  }

  function isLossyFormat(format) {
    var norm = normalizeFormat(format) || 'png';
    return FORMAT_META[norm].lossy;
  }

  function supportsAlpha(format) {
    var norm = normalizeFormat(format) || 'png';
    return FORMAT_META[norm].alpha;
  }

  function labelForFormat(format) {
    var norm = normalizeFormat(format) || 'png';
    return FORMAT_META[norm].label;
  }

  function resolveEffectiveFormat(globalSetting, originalExt, hasAlpha) {
    if (globalSetting && globalSetting !== 'original') {
      return normalizeFormat(globalSetting) || 'png';
    }
    var orig = normalizeFormat(originalExt) || 'png';
    if (hasAlpha && !supportsAlpha(orig)) {
      // Preserve transparency cleanly when exporting shape cutouts in Original mode
      return 'png';
    }
    return orig;
  }

  function padNumber(num, total) {
    var digits = total >= 100 ? 3 : 2;
    return String(num).padStart(digits, '0');
  }

  function sanitizeStem(raw) {
    return String(raw || '')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[_.]+|[_.]+$/g, '');
  }

  function applyFilenameTemplate(template, ctx) {
    var tpl = String(template || '').trim() || '{name}';
    var scanName = ctx.scanName || 'image';
    var globalIdx = padNumber(ctx.globalIndex || 1, ctx.globalTotal || 1);
    var cardIdx = padNumber(ctx.cardIndex || 1, ctx.cardTotal || 1);
    var out = tpl
      .replace(/\{name\}|\{scan_name\}|<scan_name>|<scan>/gi, scanName)
      .replace(/\{card\}/gi, cardIdx)
      .replace(/\{n\}|\{index\}/gi, globalIdx);
    return sanitizeStem(out) || (scanName + '_' + cardIdx);
  }

  function buildCardStem(scanBaseName, cardIndex1Based, totalInScan) {
    return scanBaseName + '_card_' + padNumber(cardIndex1Based, totalInScan);
  }

  function buildCardFilename(scanBaseName, cardIndex1Based, totalInScan, format) {
    return buildCardStem(scanBaseName, cardIndex1Based, totalInScan) + '.' + extensionForFormat(format);
  }

  function parseCustomFilename(rawInput, fallbackStem, fallbackFormat) {
    var trimmed = String(rawInput || '').trim();
    var fbFormat = normalizeFormat(fallbackFormat) || 'png';
    if (!trimmed) {
      return { stem: fallbackStem, format: fbFormat, validExt: true, badExt: null };
    }

    var dot = trimmed.lastIndexOf('.');
    if (dot > 0 && dot < trimmed.length - 1) {
      var candidateExt = trimmed.slice(dot + 1).toLowerCase();
      var normalized = normalizeFormat(candidateExt);
      var stemPart = sanitizeStem(trimmed.slice(0, dot)) || fallbackStem;
      if (normalized) {
        return { stem: stemPart, format: normalized, validExt: true, badExt: null };
      }
      return { stem: stemPart, format: fbFormat, validExt: false, badExt: '.' + candidateExt };
    }

    return {
      stem: sanitizeStem(trimmed) || fallbackStem,
      format: fbFormat,
      validExt: true,
      badExt: null
    };
  }

  function flattenOnWhite(canvas) {
    var target = document.createElement('canvas');
    target.width = canvas.width;
    target.height = canvas.height;
    var ctx = target.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.drawImage(canvas, 0, 0);
    return target;
  }

  function encodeBmp24(canvas) {
    var flat = flattenOnWhite(canvas);
    var w = flat.width;
    var h = flat.height;
    var imgData = flat.getContext('2d').getImageData(0, 0, w, h).data;

    var rowStride = Math.ceil((w * 3) / 4) * 4;
    var pixelBytes = rowStride * h;
    var headerBytes = 54;
    var buf = new ArrayBuffer(headerBytes + pixelBytes);
    var view = new DataView(buf);
    var out = new Uint8Array(buf);

    out[0] = 0x42; // 'B'
    out[1] = 0x4d; // 'M'
    view.setUint32(2, headerBytes + pixelBytes, true);
    view.setUint32(10, headerBytes, true);
    view.setUint32(14, 40, true);
    view.setInt32(18, w, true);
    view.setInt32(22, h, true);
    view.setUint16(26, 1, true);
    view.setUint16(28, 24, true);
    view.setUint32(34, pixelBytes, true);
    view.setInt32(38, 2835, true);
    view.setInt32(42, 2835, true);

    for (var y = 0; y < h; y++) {
      var srcRow = (h - 1 - y) * w * 4;
      var dstRow = headerBytes + y * rowStride;
      for (var x = 0; x < w; x++) {
        var si = srcRow + x * 4;
        var di = dstRow + x * 3;
        out[di] = imgData[si + 2];
        out[di + 1] = imgData[si + 1];
        out[di + 2] = imgData[si];
      }
    }

    return new Blob([buf], { type: 'image/bmp' });
  }

  function canvasToBlob(canvas, format, qualityPct) {
    var norm = normalizeFormat(format) || 'png';
    if (norm === 'bmp') {
      return Promise.resolve(encodeBmp24(canvas));
    }

    var meta = FORMAT_META[norm];
    var q = meta.lossy ? Math.max(0.5, Math.min(1, (Number(qualityPct) || 92) / 100)) : undefined;
    var target = (norm === 'jpg' || norm === 'jpeg') ? flattenOnWhite(canvas) : canvas;

    return new Promise(function (resolve, reject) {
      target.toBlob(function (blob) {
        if (!blob) {
          reject(new Error('Failed to encode image as .' + meta.ext));
          return;
        }
        if (blob.type && blob.type !== meta.mime && norm === 'webp') {
          reject(new Error('This browser cannot encode WebP images. Try PNG, JPG, or BMP.'));
          return;
        }
        resolve(blob);
      }, meta.mime, q);
    });
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  async function downloadSingleCard(canvas, filename, format, qualityPct) {
    var blob = await canvasToBlob(canvas, format, qualityPct);
    triggerDownload(blob, filename);
    return blob.size;
  }

  function makeUniqueFilename(name, usedSet) {
    var key = name.toLowerCase();
    if (!usedSet.has(key)) {
      usedSet.add(key);
      return name;
    }
    var dot = name.lastIndexOf('.');
    var stem = dot >= 0 ? name.slice(0, dot) : name;
    var ext = dot >= 0 ? name.slice(dot) : '';
    var n = 2;
    while (usedSet.has((stem + '_' + n + ext).toLowerCase())) n++;
    var unique = stem + '_' + n + ext;
    usedSet.add(unique.toLowerCase());
    return unique;
  }

  async function downloadAllAsZip(entries, options) {
    if (!global.JSZip) {
      throw new Error('JSZip library is unavailable.');
    }
    var opts = options || {};
    var defaultFormat = normalizeFormat(opts.format) || 'png';
    var qualityPct = Number(opts.qualityPct) || 92;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
    var checkControl = typeof opts.checkControl === 'function' ? opts.checkControl : function () { return Promise.resolve(true); };

    var zip = new global.JSZip();
    var usedNames = new Set();

    for (var i = 0; i < entries.length; i++) {
      var keepGoing = await checkControl(i, entries.length);
      if (!keepGoing) return { cancelled: true, count: i };

      var entry = entries[i];
      var entryFormat = normalizeFormat(entry.format) || defaultFormat;
      var uniqueName = makeUniqueFilename(entry.filename, usedNames);
      onProgress(i, entries.length, 'Encoding ' + uniqueName + '…');

      var blob;
      if (entry.getBlob) {
        blob = await entry.getBlob(entryFormat, qualityPct);
      } else {
        blob = await canvasToBlob(entry.canvas, entryFormat, qualityPct);
      }
      zip.file(uniqueName, blob, {
        compression: 'DEFLATE',
        compressionOptions: { level: isLossyFormat(entryFormat) ? 1 : 6 }
      });
      await new Promise(function (r) { setTimeout(r, 0); });
    }

    onProgress(entries.length, entries.length, 'Packaging ZIP archive…');
    var zipBlob = await zip.generateAsync({ type: 'blob' });

    var dateStr = new Date().toISOString().slice(0, 10);
    var zipName = (opts.zipPrefix || 'cropped_images') + '_' + dateStr + '.zip';
    triggerDownload(zipBlob, zipName);
    return { cancelled: false, zipName: zipName, count: entries.length, bytes: zipBlob.size };
  }

  global.CardSheetExporter = {
    SUPPORTED_FORMATS: SUPPORTED_FORMATS,
    normalizeFormat: normalizeFormat,
    extensionForFormat: extensionForFormat,
    isLossyFormat: isLossyFormat,
    supportsAlpha: supportsAlpha,
    labelForFormat: labelForFormat,
    resolveEffectiveFormat: resolveEffectiveFormat,
    applyFilenameTemplate: applyFilenameTemplate,
    buildCardStem: buildCardStem,
    buildCardFilename: buildCardFilename,
    parseCustomFilename: parseCustomFilename,
    encodeBmp24: encodeBmp24,
    canvasToBlob: canvasToBlob,
    downloadSingleCard: downloadSingleCard,
    downloadAllAsZip: downloadAllAsZip
  };
})(window);
