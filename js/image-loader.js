(function (global) {
  'use strict';

  var SUPPORTED_EXT = /\.(jpe?g|png|bmp|webp|avif|tiff?)$/i;
  var TIFF_EXT = /\.tiff?$/i;

  function sanitizeBaseName(filename) {
    var stem = String(filename || 'image')
      .replace(/\.[^.]+$/, '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return stem || 'image';
  }

  function detectOriginalExt(filename, mimeType) {
    var match = String(filename || '').match(/\.([^.]+)$/);
    var ext = match ? match[1].toLowerCase() : '';
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'bmp') {
      return ext;
    }
    if (mimeType) {
      var m = mimeType.toLowerCase();
      if (m === 'image/png') return 'png';
      if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
      if (m === 'image/webp') return 'webp';
      if (m === 'image/bmp' || m === 'image/x-ms-bmp') return 'bmp';
    }
    return 'png';
  }

  function isSupportedFile(file) {
    if (!file) return false;
    if (file.type && /^image\/(jpeg|jpg|png|bmp|webp|avif|tiff|x-ms-bmp)$/i.test(file.type)) {
      return true;
    }
    return SUPPORTED_EXT.test(file.name || '');
  }

  function isTiffFile(file) {
    return (file.type && /tiff/i.test(file.type)) || TIFF_EXT.test(file.name || '');
  }

  function makeCanvas(width, height) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(width));
    c.height = Math.max(1, Math.round(height));
    return c;
  }

  function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function revokeObjectUrl(url) {
    if (url && typeof url === 'string' && url.indexOf('blob:') === 0) {
      try { URL.revokeObjectURL(url); } catch (_err) { /* ignore */ }
    }
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode canvas blob.'));
      }, mime || 'image/jpeg', quality);
    });
  }

  function makeScaledCanvas(sourceCanvas, maxEdge) {
    var w = sourceCanvas.width;
    var h = sourceCanvas.height;
    var scale = Math.min(1, maxEdge / Math.max(w, h));
    var out = makeCanvas(w * scale, h * scale);
    var ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, out.width, out.height);
    return out;
  }

  /**
   * Generate a lightweight compressed thumbnail Blob URL (caller revokes on cleanup).
   */
  async function createThumbObjectUrl(sourceCanvas, maxEdge, preserveAlpha) {
    var thumb = makeScaledCanvas(sourceCanvas, maxEdge || 250);
    try {
      var blob = await canvasToBlob(thumb, preserveAlpha ? 'image/png' : 'image/jpeg', 0.8);
      return URL.createObjectURL(blob);
    } finally {
      releaseCanvas(thumb);
    }
  }

  function createThumbnailUrl(sourceCanvas, maxEdge, preserveAlpha) {
    var thumb = makeScaledCanvas(sourceCanvas, maxEdge || 200);
    try {
      return thumb.toDataURL(preserveAlpha ? 'image/png' : 'image/jpeg', 0.82);
    } finally {
      releaseCanvas(thumb);
    }
  }

  /**
   * Decode a Blob/File into a temporary full-resolution canvas (always call releaseCanvas when done).
   */
  async function decodeBlobToCanvas(blob, label) {
    if (typeof global.createImageBitmap === 'function') {
      try {
        var bitmap = await global.createImageBitmap(blob, { imageOrientation: 'from-image' });
        var canvas = makeCanvas(bitmap.width, bitmap.height);
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        if (typeof bitmap.close === 'function') bitmap.close();
        return canvas;
      } catch (_err) {
        // Fallback below for BMP/AVIF quirks
      }
    }

    var objectUrl = URL.createObjectURL(blob);
    try {
      var img = await new Promise(function (resolve, reject) {
        var el = new Image();
        el.onload = function () { resolve(el); };
        el.onerror = function () { reject(new Error('Could not decode image: ' + (label || 'blob'))); };
        el.src = objectUrl;
      });
      var c = makeCanvas(img.naturalWidth || img.width, img.naturalHeight || img.height);
      c.getContext('2d').drawImage(img, 0, 0);
      return c;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function buildPageRecord(filename, baseName, originalExt, sourceBlob, fullCanvas) {
    var w = fullCanvas.width;
    var h = fullCanvas.height;
    var previewCanvas = makeScaledCanvas(fullCanvas, 900);
    var thumbUrl = await createThumbObjectUrl(previewCanvas, 180, false);
    return {
      filename: filename,
      baseName: baseName,
      originalExt: originalExt,
      sourceBlob: sourceBlob,
      previewCanvas: previewCanvas,
      width: w,
      height: h,
      thumbUrl: thumbUrl
    };
  }

  async function loadImageFile(file) {
    var baseStem = sanitizeBaseName(file.name);
    var originalExt = detectOriginalExt(file.name, file.type);

    if (isTiffFile(file)) {
      if (!global.UTIF || typeof global.UTIF.decode !== 'function') {
        throw new Error('TIFF decoder (UTIF.js) is unavailable.');
      }
      var buffer = await file.arrayBuffer();
      var ifds = global.UTIF.decode(buffer);
      if (!ifds || !ifds.length) {
        throw new Error('No readable pages found in TIFF file: ' + file.name);
      }

      var pages = [];
      var isMulti = ifds.length > 1;
      for (var i = 0; i < ifds.length; i++) {
        var ifd = ifds[i];
        global.UTIF.decodeImage(buffer, ifd);
        var rgba = global.UTIF.toRGBA8(ifd);
        if (!ifd.width || !ifd.height || !rgba || !rgba.length) continue;

        var fullCanvas = makeCanvas(ifd.width, ifd.height);
        try {
          var clamped = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
          fullCanvas.getContext('2d').putImageData(new ImageData(clamped, ifd.width, ifd.height), 0, 0);
          // Persist TIFF page as compressed PNG Blob so raw 35MB RGBA canvas is freed immediately
          var pageBlob = await canvasToBlob(fullCanvas, 'image/png');
          var suffix = isMulti ? '_p' + (i + 1) : '';
          var displayName = isMulti ? file.name + ' (page ' + (i + 1) + ')' : file.name;
          pages.push(await buildPageRecord(displayName, baseStem + suffix, 'png', pageBlob, fullCanvas));
        } finally {
          releaseCanvas(fullCanvas);
        }
        // Yield between multi-page TIFF pages
        await new Promise(function (r) { setTimeout(r, 0); });
      }
      if (!pages.length) throw new Error('Could not extract image data from TIFF: ' + file.name);
      return pages;
    }

    // Standard JPG/PNG/WebP/BMP/AVIF: keep original compressed File directly as sourceBlob!
    var decoded = await decodeBlobToCanvas(file, file.name);
    try {
      var rec = await buildPageRecord(file.name, baseStem, originalExt, file, decoded);
      return [rec];
    } finally {
      releaseCanvas(decoded);
    }
  }

  global.CardSheetLoader = {
    isSupportedFile: isSupportedFile,
    isTiffFile: isTiffFile,
    sanitizeBaseName: sanitizeBaseName,
    detectOriginalExt: detectOriginalExt,
    releaseCanvas: releaseCanvas,
    revokeObjectUrl: revokeObjectUrl,
    canvasToBlob: canvasToBlob,
    makeScaledCanvas: makeScaledCanvas,
    createThumbObjectUrl: createThumbObjectUrl,
    createThumbnailUrl: createThumbnailUrl,
    decodeBlobToCanvas: decodeBlobToCanvas,
    loadImageFile: loadImageFile
  };
})(window);
