(function (global) {
  'use strict';

  var PORTRAIT_PRESETS = [
    { id: 'us-passport',     label: 'US Passport (2×2 in)',         w: 600, h: 600, ratio: 1,         facePct: 54, eyeTopPct: 39 },
    { id: 'eu-uk-in-pass',   label: 'EU / UK / India (35×45 mm)',   w: 413, h: 531, ratio: 35 / 45,   facePct: 55, eyeTopPct: 40 },
    { id: 'in-visa',         label: 'India Visa / OCI (2×2 in)',    w: 600, h: 600, ratio: 1,         facePct: 54, eyeTopPct: 39 },
    { id: 'canada-passport', label: 'Canada Passport (50×70 mm)',   w: 591, h: 827, ratio: 50 / 70,   facePct: 50, eyeTopPct: 39 },
    { id: 'headshot-3-4',    label: 'ID Badge / Headshot (3:4)',    w: 600, h: 800, ratio: 3 / 4,     facePct: 48, eyeTopPct: 38 },
    { id: 'avatar-1-1',      label: 'Square Profile (1:1)',         w: 512, h: 512, ratio: 1,         facePct: 46, eyeTopPct: 40 }
  ];

  var MANUAL_RATIOS = [
    { id: 'free',  label: 'Free',    ratio: null },
    { id: '1:1',   label: '1:1',     ratio: 1 },
    { id: '4:3',   label: '4:3',     ratio: 4 / 3 },
    { id: '3:2',   label: '3:2',     ratio: 3 / 2 },
    { id: '16:9',  label: '16:9',    ratio: 16 / 9 },
    { id: '3:4',   label: '3:4',     ratio: 3 / 4 },
    { id: 'cr80',  label: 'ID CR80', ratio: 85.6 / 53.98 }
  ];

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function findPortraitPreset(id) {
    return PORTRAIT_PRESETS.find(function (p) { return p.id === id; }) || PORTRAIT_PRESETS[0];
  }

  function computeCenteredFallback(imgW, imgH, ratio) {
    var fw = imgW * 0.8;
    var fh = fw / ratio;
    if (fh > imgH * 0.85) {
      fh = imgH * 0.85;
      fw = fh * ratio;
    }
    return {
      x: (imgW - fw) / 2,
      y: (imgH - fh) / 2,
      w: fw,
      h: fh
    };
  }

  function isFiniteInBounds(pt, imgW, imgH) {
    return Boolean(
      pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) &&
      pt.x >= 0 && pt.x <= imgW && pt.y >= 0 && pt.y <= imgH
    );
  }

  /**
   * Compute a standard ID / passport / visa crop rectangle centered on a detected face.
   * Uses the midpoint between left-eye and right-eye landmarks (when valid) for horizontal
   * centering and the vertical eye-line offset, with bounds sanity checks and safe clamping
   * so tight photos never produce blank white crops.
   */
  function computePortraitRect(imgW, imgH, face, preset, opts) {
    var options = opts || {};
    var ratio = preset.ratio;
    var facePct = clamp((Number(options.facePct) || preset.facePct) / 100, 0.25, 0.8);
    var eyeTopPct = clamp((Number(options.eyeTopPct) || preset.eyeTopPct) / 100, 0.22, 0.58);

    if (!face || !face.box || !Number.isFinite(face.box.w) || !Number.isFinite(face.box.h) || face.box.w <= 4 || face.box.h <= 4) {
      return computeCenteredFallback(imgW, imgH, ratio);
    }

    var b = face.box;
    var boxCx = b.x + b.w / 2;
    var boxCy = b.y + b.h / 2;

    // Sanity check: bounding box center must lie within image bounds
    if (!isFiniteInBounds({ x: boxCx, y: boxCy }, imgW, imgH)) {
      return computeCenteredFallback(imgW, imgH, ratio);
    }

    // Estimate full head height (detector boxes sit slightly tight around brows-to-chin)
    var headH = b.h * 1.18;
    var cropH = headH / facePct;
    var cropW = cropH * ratio;

    // Cap crop size to fit inside image when zoomed out too far on tight portrait photos
    // (preserving the requested aspect ratio and avoiding huge blank white borders)
    if (cropW > imgW) {
      cropW = imgW;
      cropH = cropW / ratio;
    }
    if (cropH > imgH) {
      cropH = imgH;
      cropW = cropH * ratio;
    }

    // Anchor horizontally and vertically using midpoint of left-eye & right-eye landmarks
    var faceCx = boxCx;
    var eyeY = b.y + b.h * 0.38;
    var lms = face.landmarks || face.keypoints || [];
    if (lms.length >= 2 && isFiniteInBounds(lms[0], imgW, imgH) && isFiniteInBounds(lms[1], imgW, imgH)) {
      var eyeMidX = (lms[0].x + lms[1].x) / 2;
      var eyeMidY = (lms[0].y + lms[1].y) / 2;
      if (isFiniteInBounds({ x: eyeMidX, y: eyeMidY }, imgW, imgH)) {
        faceCx = eyeMidX;
        eyeY = eyeMidY;
      }
    }

    // Final sanity check on eye line anchor
    if (!isFiniteInBounds({ x: faceCx, y: eyeY }, imgW, imgH)) {
      return computeCenteredFallback(imgW, imgH, ratio);
    }

    var cropX = faceCx - cropW / 2;
    var cropY = eyeY - cropH * eyeTopPct;

    // Shift strictly inward inside [0, imgW] × [0, imgH] so no blank/white edge bands appear
    cropX = clamp(cropX, 0, Math.max(0, imgW - cropW));
    cropY = clamp(cropY, 0, Math.max(0, imgH - cropH));

    return { x: cropX, y: cropY, w: cropW, h: cropH };
  }

  /**
   * Compute crop rect for Pixel / Percentage mode.
   */
  function computePixelOrPercentRect(imgW, imgH, settings) {
    if (settings.subMode === 'percent') {
      var top = clamp(Number(settings.trimTop) || 0, 0, 48) / 100;
      var right = clamp(Number(settings.trimRight) || 0, 0, 48) / 100;
      var bottom = clamp(Number(settings.trimBottom) || 0, 0, 48) / 100;
      var left = clamp(Number(settings.trimLeft) || 0, 0, 48) / 100;
      var x = imgW * left;
      var y = imgH * top;
      var w = Math.max(8, imgW * (1 - left - right));
      var h = Math.max(8, imgH * (1 - top - bottom));
      return { x: x, y: y, w: w, h: h };
    }

    // Exact pixel dimensions with 3x3 anchor grid
    var targetW = Math.max(16, Number(settings.targetW) || imgW);
    var targetH = Math.max(16, Number(settings.targetH) || imgH);
    var anchor = settings.anchor || 'mc'; // [t|m|b][l|c|r]
    var vKey = anchor.charAt(0);
    var hKey = anchor.charAt(1);

    var cropW = targetW;
    var cropH = targetH;

    if (settings.fitMode !== 'exact') {
      // Crop-to-fill: preserve target aspect ratio while fitting maximally inside the image
      var targetRatio = targetW / targetH;
      var imgRatio = imgW / imgH;
      if (imgRatio > targetRatio) {
        cropH = imgH;
        cropW = cropH * targetRatio;
      } else {
        cropW = imgW;
        cropH = cropW / targetRatio;
      }
    } else {
      cropW = Math.min(imgW, targetW);
      cropH = Math.min(imgH, targetH);
    }

    var ax = hKey === 'l' ? 0 : (hKey === 'r' ? imgW - cropW : (imgW - cropW) / 2);
    var ay = vKey === 't' ? 0 : (vKey === 'b' ? imgH - cropH : (imgH - cropH) / 2);

    return {
      x: ax,
      y: ay,
      w: cropW,
      h: cropH,
      outW: Math.round(targetW),
      outH: Math.round(targetH)
    };
  }

  /**
   * Default normalized crop rect [0..1] constrained by an optional aspect ratio.
   */
  function defaultNormalizedRect(imgW, imgH, ratio) {
    if (!ratio) {
      return { x: 0.08, y: 0.08, w: 0.84, h: 0.84 };
    }
    var imgRatio = imgW / imgH;
    var nw;
    var nh;
    if (imgRatio > ratio) {
      nh = 0.84;
      nw = (nh * ratio) / imgRatio;
    } else {
      nw = 0.84;
      nh = (nw * imgRatio) / ratio;
    }
    return {
      x: (1 - nw) / 2,
      y: (1 - nh) / 2,
      w: nw,
      h: nh
    };
  }

  function normToPixelRect(norm, imgW, imgH) {
    return {
      x: norm.x * imgW,
      y: norm.y * imgH,
      w: Math.max(8, norm.w * imgW),
      h: Math.max(8, norm.h * imgH)
    };
  }

  function pixelToNormRect(rect, imgW, imgH) {
    return {
      x: clamp(rect.x / imgW, 0, 1),
      y: clamp(rect.y / imgH, 0, 1),
      w: clamp(rect.w / imgW, 0.02, 1),
      h: clamp(rect.h / imgH, 0.02, 1)
    };
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    var rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  /**
   * Render a rectangular crop (supporting out-of-bounds white/bg padding, resizing, shape mask, and rotation).
   */
  function renderCroppedCanvas(sourceCanvas, rect, opts) {
    var options = opts || {};
    var outW = Math.max(1, Math.round(options.outW || rect.w));
    var outH = Math.max(1, Math.round(options.outH || rect.h));
    var shape = options.shape || 'rect'; // 'rect' | 'rounded' | 'circle'
    var radiusPct = clamp(Number(options.radiusPct) || 0, 0, 50);
    var bgFill = options.bgFill || null; // e.g. '#ffffff' for passport out-of-bounds padding
    var userRotation = Number(options.userRotation) || 0;

    // Limit extreme canvas allocation safely
    var maxCap = 4096;
    if (Math.max(outW, outH) > maxCap) {
      var capScale = maxCap / Math.max(outW, outH);
      outW = Math.max(1, Math.round(outW * capScale));
      outH = Math.max(1, Math.round(outH * capScale));
    }

    var out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    var ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    var hasAlphaMask = shape === 'rounded' || shape === 'circle';
    if (!hasAlphaMask && bgFill) {
      ctx.fillStyle = bgFill;
      ctx.fillRect(0, 0, outW, outH);
    }

    ctx.save();
    if (shape === 'circle') {
      ctx.beginPath();
      ctx.ellipse(outW / 2, outH / 2, outW / 2, outH / 2, 0, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      if (bgFill) {
        ctx.fillStyle = bgFill;
        ctx.fillRect(0, 0, outW, outH);
      }
    } else if (shape === 'rounded' && radiusPct > 0) {
      var radPx = (Math.min(outW, outH) * radiusPct) / 100;
      drawRoundedRectPath(ctx, 0, 0, outW, outH, radPx);
      ctx.clip();
      if (bgFill) {
        ctx.fillStyle = bgFill;
        ctx.fillRect(0, 0, outW, outH);
      }
    }

    // Clamp source crop box strictly to [0, srcW] × [0, srcH] (always read natural dimensions when available)
    var srcW = sourceCanvas.naturalWidth || sourceCanvas.width;
    var srcH = sourceCanvas.naturalHeight || sourceCanvas.height;
    var rx = Number.isFinite(rect.x) ? rect.x : 0;
    var ry = Number.isFinite(rect.y) ? rect.y : 0;
    var rw = Number.isFinite(rect.w) && rect.w > 1 ? rect.w : srcW;
    var rh = Number.isFinite(rect.h) && rect.h > 1 ? rect.h : srcH;

    var sx0 = clamp(rx, 0, srcW);
    var sy0 = clamp(ry, 0, srcH);
    var sx1 = clamp(rx + rw, 0, srcW);
    var sy1 = clamp(ry + rh, 0, srcH);

    if (sx1 - sx0 >= 2 && sy1 - sy0 >= 2) {
      var scaleX = outW / rw;
      var scaleY = outH / rh;
      var dx = (sx0 - rx) * scaleX;
      var dy = (sy0 - ry) * scaleY;
      var dw = (sx1 - sx0) * scaleX;
      var dh = (sy1 - sy0) * scaleY;
      ctx.drawImage(sourceCanvas, sx0, sy0, sx1 - sx0, sy1 - sy0, dx, dy, dw, dh);
    } else if (srcW > 0 && srcH > 0) {
      // Safety net: never emit a blank white output tile if a crop box somehow fell outside image bounds
      ctx.drawImage(sourceCanvas, 0, 0, srcW, srcH, 0, 0, outW, outH);
    }
    ctx.restore();

    var finalCanvas = userRotation && global.CardSheetDetector
      ? global.CardSheetDetector.rotateCanvas(out, userRotation)
      : out;

    return {
      canvas: finalCanvas,
      baseCanvas: out,
      width: finalCanvas.width,
      height: finalCanvas.height,
      hasAlpha: hasAlphaMask
    };
  }

  global.CardSheetCrops = {
    PORTRAIT_PRESETS: PORTRAIT_PRESETS,
    MANUAL_RATIOS: MANUAL_RATIOS,
    findPortraitPreset: findPortraitPreset,
    computePortraitRect: computePortraitRect,
    computePixelOrPercentRect: computePixelOrPercentRect,
    defaultNormalizedRect: defaultNormalizedRect,
    normToPixelRect: normToPixelRect,
    pixelToNormRect: pixelToNormRect,
    drawRoundedRectPath: drawRoundedRectPath,
    renderCroppedCanvas: renderCroppedCanvas
  };
})(window);
