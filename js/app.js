(function () {
  'use strict';

  var MODE_DEFAULT_TEMPLATES = {
    portrait: '{name}',
    manual: '{name}',
    pixel: '{name}',
    shape: '{name}'
  };

  var state = {
    mode: 'portrait',
    cvReady: false,
    aiReady: false,
    aiEngineLabel: 'Face AI',
    processing: false,
    scans: [],
    activeScanId: null,
    previewOpen: true,
    templateDirty: false,
    idSeq: 1,
    lastDeleted: null,

    portraitSettings: {
      presetId: 'headshot-3-4',
      facePct: 48,
      eyeTopPct: 38,
      resizeToPreset: true,
      showGuides: true
    },

    manualSettings: {
      scope: 'uniform',
      ratioId: 'free',
      ratio: null,
      showGuides: true,
      uniformRectNorm: { x: 0.08, y: 0.08, w: 0.84, h: 0.84 }
    },

    pixelSettings: {
      subMode: 'pixels',
      targetW: 600,
      targetH: 600,
      fitMode: 'cover',
      anchor: 'mc',
      linkPercent: true,
      trimTop: 5,
      trimRight: 5,
      trimBottom: 5,
      trimLeft: 5
    },

    shapeSettings: {
      shape: 'rounded',
      radiusPct: 14,
      lockSquare: false
    },

    exportSettings: {
      format: 'png',
      qualityPct: 92,
      template: '{name}'
    }
  };

  var batchControl = {
    active: false,
    paused: false,
    cancelled: false,
    resumeFn: null
  };

  var toastTimer = null;
  var gridTimer = null;
  var dragDepth = 0;
  var el = {};

  function cacheElements() {
    var ids = [
      'file-input', 'opencv-status', 'opencv-status-text', 'ai-status', 'ai-status-text',
      'header-export-btn', 'header-export-count',
      'progress-banner', 'progress-label', 'progress-detail', 'progress-bar',
      'batch-pause-btn', 'batch-cancel-btn',
      'sidebar-dropzone', 'sidebar-upload-btn',
      'portrait-engine-badge', 'portrait-preset-select', 'face-zoom-slider', 'face-zoom-value',
      'eye-height-slider', 'eye-height-value', 'portrait-resize-toggle', 'portrait-guides-toggle', 'redetect-faces-btn',
      'manual-scope-hint', 'manual-ratio-chips', 'manual-guides-toggle', 'manual-reset-btn',
      'pixel-fields-wrap', 'percent-fields-wrap', 'pixel-w-input', 'pixel-h-input', 'anchor-grid',
      'percent-link-toggle', 'trim-top-input', 'trim-right-input', 'trim-bottom-input', 'trim-left-input',
      'shape-radius-group', 'shape-radius-slider', 'shape-radius-value', 'shape-square-toggle', 'shape-alpha-note',
      'sidebar-card-count', 'format-select', 'jpg-quality-group', 'quality-label', 'quality-slider', 'quality-value',
      'filename-template-input', 'filename-example', 'export-zip-btn',
      'empty-state', 'hero-upload-btn', 'sample-portrait-btn',
      'loaded-workspace', 'scans-count-label', 'add-more-btn', 'clear-all-btn', 'scan-strip',
      'preview-heading', 'active-scan-meta', 'collapse-preview-btn',
      'scan-preview-body', 'stage-canvas', 'stage-hint',
      'cards-heading', 'cards-count-label', 'cards-grid', 'cards-empty-note',
      'window-drop-overlay', 'toast', 'toast-message', 'toast-action-btn', 'toast-close-btn'
    ];
    ids.forEach(function (id) { el[id] = document.getElementById(id); });
  }

  function nextId(prefix) {
    return prefix + '_' + (state.idSeq++);
  }

  /* ========================================================================
     Event-Loop Yielding & Batch Pause / Cancel Controls
     ======================================================================== */

  function yieldToUI() {
    return new Promise(function (resolve) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { setTimeout(resolve, 0); });
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  function beginBatch() {
    batchControl.active = true;
    batchControl.paused = false;
    batchControl.cancelled = false;
    batchControl.resumeFn = null;
    el['batch-pause-btn'].textContent = 'Pause';
    el['batch-pause-btn'].disabled = false;
    el['batch-cancel-btn'].disabled = false;
    el['batch-pause-btn'].hidden = false;
    el['batch-cancel-btn'].hidden = false;
  }

  function endBatch() {
    batchControl.active = false;
    batchControl.paused = false;
    batchControl.cancelled = false;
    if (batchControl.resumeFn) {
      var fn = batchControl.resumeFn;
      batchControl.resumeFn = null;
      fn();
    }
    el['batch-pause-btn'].hidden = true;
    el['batch-cancel-btn'].hidden = true;
  }

  async function checkBatchControl(doneCount, totalCount) {
    await yieldToUI();
    if (batchControl.cancelled) return false;
    if (batchControl.paused) {
      el['progress-label'].textContent = 'Paused — ' + doneCount + ' of ' + totalCount + ' completed';
      await new Promise(function (resolve) { batchControl.resumeFn = resolve; });
      if (batchControl.cancelled) return false;
    }
    return true;
  }

  /* ========================================================================
     Memory Cleanup
     ======================================================================== */

  function disposeScan(scan) {
    if (!scan) return;
    window.CardSheetLoader.revokeObjectUrl(scan.thumbUrl);
    window.CardSheetLoader.releaseCanvas(scan.previewCanvas);
    scan.previewCanvas = null;
    scan.sourceBlob = null;
    scan.thumbUrl = null;
    scan.faces = null;
  }

  /* ========================================================================
     UI Helpers
     ======================================================================== */

  function scheduleGridRender() {
    if (gridTimer) clearTimeout(gridTimer);
    gridTimer = setTimeout(function () {
      gridTimer = null;
      renderCardsGrid();
    }, 110);
  }

  function syncRangeProgress(input) {
    if (!input) return;
    var min = parseFloat(input.min || '0');
    var max = parseFloat(input.max || '100');
    var val = parseFloat(input.value || '0');
    var pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--slider-progress', pct.toFixed(2) + '%');
  }

  function setProgress(opts) {
    if (!opts || !opts.visible) {
      el['progress-banner'].hidden = true;
      return;
    }
    el['progress-banner'].hidden = false;
    el['progress-label'].textContent = opts.label || 'Working…';
    el['progress-detail'].textContent = opts.detail || '';
    if (typeof opts.value === 'number' && typeof opts.max === 'number' && opts.max > 0) {
      el['progress-bar'].max = opts.max;
      el['progress-bar'].value = opts.value;
    } else {
      el['progress-bar'].removeAttribute('value');
    }
  }

  function showToast(message, actionLabel, onAction) {
    clearTimeout(toastTimer);
    el['toast-message'].textContent = message;
    if (actionLabel && typeof onAction === 'function') {
      el['toast-action-btn'].textContent = actionLabel;
      el['toast-action-btn'].hidden = false;
      el['toast-action-btn'].onclick = function () { hideToast(); onAction(); };
    } else {
      el['toast-action-btn'].hidden = true;
      el['toast-action-btn'].onclick = null;
    }
    el['toast'].hidden = false;
    toastTimer = setTimeout(hideToast, actionLabel ? 6500 : 3800);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    el['toast'].hidden = true;
  }

  function getActiveScan() {
    for (var i = 0; i < state.scans.length; i++) {
      if (state.scans[i].id === state.activeScanId) return state.scans[i];
    }
    return state.scans[0] || null;
  }

  function createScanRecord(page) {
    var defaultNorm = window.CardSheetCrops.defaultNormalizedRect(page.width, page.height, null);
    return {
      id: nextId('img'),
      filename: page.filename,
      baseName: page.baseName,
      originalExt: page.originalExt || 'png',
      sourceBlob: page.sourceBlob,
      previewCanvas: page.previewCanvas,
      width: page.width,
      height: page.height,
      thumbUrl: page.thumbUrl,
      // Portrait AI
      faces: null,
      portraitRectOverride: null,
      portraitRotation: 0,
      portraitDeleted: false,
      portraitCustomStem: null,
      portraitCustomFormat: null,
      // Manual Crop
      manualRectNorm: { x: defaultNorm.x, y: defaultNorm.y, w: defaultNorm.w, h: defaultNorm.h },
      manualRotation: 0,
      manualDeleted: false,
      manualCustomStem: null,
      manualCustomFormat: null,
      // Pixel / %
      pixelRotation: 0,
      pixelDeleted: false,
      pixelCustomStem: null,
      pixelCustomFormat: null,
      // Shape Crop
      shapeRectNorm: { x: defaultNorm.x, y: defaultNorm.y, w: defaultNorm.w, h: defaultNorm.h },
      shapeRotation: 0,
      shapeDeleted: false,
      shapeCustomStem: null,
      shapeCustomFormat: null
    };
  }

  /* ========================================================================
     Per-Mode Geometry & Encoding
     ======================================================================== */

  function getPortraitRectForScan(scan) {
    if (scan.portraitRectOverride) return scan.portraitRectOverride;
    var preset = window.CardSheetCrops.findPortraitPreset(state.portraitSettings.presetId);
    var face = (scan.faces && scan.faces.length) ? scan.faces[0] : null;
    return window.CardSheetCrops.computePortraitRect(scan.width, scan.height, face, preset, {
      facePct: state.portraitSettings.facePct,
      eyeTopPct: state.portraitSettings.eyeTopPct
    });
  }

  function getManualRectForScan(scan) {
    var norm = state.manualSettings.scope === 'uniform'
      ? state.manualSettings.uniformRectNorm
      : scan.manualRectNorm;
    return window.CardSheetCrops.normToPixelRect(norm, scan.width, scan.height);
  }

  function getShapeRectForScan(scan) {
    if (state.shapeSettings.lockSquare) {
      var side = Math.min(scan.width, scan.height);
      var rect = window.CardSheetCrops.normToPixelRect(scan.shapeRectNorm, scan.width, scan.height);
      var cx = rect.x + rect.w / 2;
      var cy = rect.y + rect.h / 2;
      var sq = Math.min(side, Math.max(rect.w, rect.h));
      return {
        x: Math.max(0, Math.min(scan.width - sq, cx - sq / 2)),
        y: Math.max(0, Math.min(scan.height - sq, cy - sq / 2)),
        w: sq,
        h: sq
      };
    }
    return window.CardSheetCrops.normToPixelRect(scan.shapeRectNorm, scan.width, scan.height);
  }

  function buildCropSpec(scan, mode) {
    if (mode === 'portrait') {
      var preset = window.CardSheetCrops.findPortraitPreset(state.portraitSettings.presetId);
      var pr = getPortraitRectForScan(scan);
      var primaryFace = (scan.faces && scan.faces.length) ? scan.faces[0] : null;
      var isManual = Boolean(scan.portraitRectOverride);
      var noFace = Boolean(scan.faces && !primaryFace && !isManual);
      var lowConf = Boolean(primaryFace && !isManual && typeof primaryFace.score === 'number' && primaryFace.score < 0.75);
      return {
        rect: pr,
        outW: state.portraitSettings.resizeToPreset ? preset.w : Math.round(pr.w),
        outH: state.portraitSettings.resizeToPreset ? preset.h : Math.round(pr.h),
        shape: 'rect', radiusPct: 0, bgFill: '#ffffff',
        userRotation: scan.portraitRotation || 0, hasAlpha: false,
        noFace: noFace, lowConfidence: lowConf,
        faceScore: primaryFace ? primaryFace.score : null,
        manual: isManual
      };
    }
    if (mode === 'manual') {
      var mr = getManualRectForScan(scan);
      return {
        rect: mr, outW: Math.round(mr.w), outH: Math.round(mr.h),
        shape: 'rect', radiusPct: 0, bgFill: null,
        userRotation: scan.manualRotation || 0, hasAlpha: false, manual: false
      };
    }
    if (mode === 'pixel') {
      var pxr = window.CardSheetCrops.computePixelOrPercentRect(scan.width, scan.height, state.pixelSettings);
      return {
        rect: pxr, outW: pxr.outW || Math.round(pxr.w), outH: pxr.outH || Math.round(pxr.h),
        shape: 'rect', radiusPct: 0, bgFill: null,
        userRotation: scan.pixelRotation || 0, hasAlpha: false, manual: false
      };
    }
    var sr = getShapeRectForScan(scan);
    var isAlphaShape = state.shapeSettings.shape === 'rounded' || state.shapeSettings.shape === 'circle';
    return {
      rect: sr, outW: Math.round(sr.w), outH: Math.round(sr.h),
      shape: state.shapeSettings.shape, radiusPct: state.shapeSettings.radiusPct,
      bgFill: null, userRotation: scan.shapeRotation || 0, hasAlpha: isAlphaShape, manual: false
    };
  }

  function countAllOutputs() {
    var mode = state.mode;
    var count = 0;
    for (var i = 0; i < state.scans.length; i++) {
      if (!state.scans[i][mode + 'Deleted']) count += 1;
    }
    return count;
  }

  function collectOutputMetas() {
    var mode = state.mode;
    var activeItems = state.scans.filter(function (s) { return !s[mode + 'Deleted']; });
    var globalTotal = activeItems.length;

    return activeItems.map(function (s, idx) {
      var spec = buildCropSpec(s, mode);
      var defaultStem = window.CardSheetExporter.applyFilenameTemplate(state.exportSettings.template, {
        scanName: s.baseName, cardIndex: 1, cardTotal: 1,
        globalIndex: idx + 1, globalTotal: globalTotal
      });
      var customStem = s[mode + 'CustomStem'];
      var customFmt = s[mode + 'CustomFormat'];
      var effFmt = customFmt || window.CardSheetExporter.resolveEffectiveFormat(
        state.exportSettings.format, s.originalExt, spec.hasAlpha
      );
      var stem = customStem || defaultStem;
      var swapped = spec.userRotation === 90 || spec.userRotation === 270;
      return {
        id: s.id + '_' + mode, scan: s, mode: mode, spec: spec,
        defaultStem: defaultStem, stem: stem, customStem: customStem, customFormat: customFmt,
        exportFormat: effFmt, filename: stem + '.' + window.CardSheetExporter.extensionForFormat(effFmt),
        width: swapped ? spec.outH : spec.outW, height: swapped ? spec.outW : spec.outH,
        hasAlpha: spec.hasAlpha, manual: spec.manual,
        badgeText: spec.noFace
          ? 'No face — check crop'
          : (spec.lowConfidence ? 'Low confidence — check crop' : (spec.manual ? 'Adjusted' : '')),
        badgeWarn: Boolean(spec.noFace || spec.lowConfidence),
        badgeTitle: spec.lowConfidence && typeof spec.faceScore === 'number'
          ? 'Detection confidence: ' + Math.round(spec.faceScore * 100) + '% — check framing'
          : ''
      };
    });
  }

  function buildLightweightThumb(item) {
    var s = item.scan;
    var spec = item.spec;
    var pSrc = s.previewCanvas;
    var sx = pSrc.width / s.width;
    var sy = pSrc.height / s.height;
    var pRect = { x: spec.rect.x * sx, y: spec.rect.y * sy, w: spec.rect.w * sx, h: spec.rect.h * sy };
    var scale = Math.min(1, 250 / Math.max(spec.outW, spec.outH));
    var rendered = window.CardSheetCrops.renderCroppedCanvas(pSrc, pRect, {
      outW: Math.max(16, Math.round(spec.outW * scale)),
      outH: Math.max(16, Math.round(spec.outH * scale)),
      shape: spec.shape, radiusPct: spec.radiusPct, bgFill: spec.bgFill, userRotation: spec.userRotation
    });
    try {
      return rendered.canvas.toDataURL(spec.hasAlpha ? 'image/png' : 'image/jpeg', 0.8);
    } finally {
      if (rendered.canvas !== rendered.baseCanvas) window.CardSheetLoader.releaseCanvas(rendered.canvas);
      window.CardSheetLoader.releaseCanvas(rendered.baseCanvas);
    }
  }

  async function encodeOutputToBlob(item, format, qualityPct) {
    var fullCanvas = await window.CardSheetLoader.decodeBlobToCanvas(item.scan.sourceBlob, item.scan.filename);
    var cropped = null;
    try {
      var spec = buildCropSpec(item.scan, item.mode);
      cropped = window.CardSheetCrops.renderCroppedCanvas(fullCanvas, spec.rect, spec);
      return await window.CardSheetExporter.canvasToBlob(cropped.canvas, format, qualityPct);
    } finally {
      window.CardSheetLoader.releaseCanvas(fullCanvas);
      if (cropped) {
        if (cropped.canvas !== cropped.baseCanvas) window.CardSheetLoader.releaseCanvas(cropped.canvas);
        window.CardSheetLoader.releaseCanvas(cropped.baseCanvas);
      }
    }
  }

  /* ========================================================================
     UI Rendering (Single-Page Grid, ~250px Lazy Thumbnails)
     ======================================================================== */

  function updateExportUI() {
    var total = countAllOutputs();
    var noun = total === 1 ? 'item' : 'items';
    el['sidebar-card-count'].textContent = total + ' ' + noun;
    el['header-export-count'].textContent = String(total);
    el['header-export-count'].hidden = total === 0;
    el['header-export-btn'].disabled = total === 0 || state.processing;
    el['export-zip-btn'].disabled = total === 0 || state.processing;
    el['redetect-faces-btn'].disabled = state.scans.length === 0 || state.processing;
    el['manual-reset-btn'].disabled = state.scans.length === 0;

    var fmt = state.exportSettings.format;
    var hasLossy = fmt === 'jpg' || fmt === 'jpeg' || fmt === 'webp' ||
      (fmt === 'original' && state.scans.some(function (s) {
        return window.CardSheetExporter.isLossyFormat(s.originalExt);
      }));
    el['jpg-quality-group'].hidden = !hasLossy;
    if (hasLossy) {
      el['quality-label'].textContent = (fmt === 'original' ? 'Lossy' : window.CardSheetExporter.labelForFormat(fmt)) + ' Quality';
    }

    var activeScan = getActiveScan();
    var previewStem = window.CardSheetExporter.applyFilenameTemplate(state.exportSettings.template, {
      scanName: activeScan ? activeScan.baseName : 'photo_01',
      cardIndex: 1, cardTotal: 1, globalIndex: 1, globalTotal: Math.max(1, total)
    });
    var hasAlphaPreview = state.mode === 'shape' && state.shapeSettings.shape !== 'rect';
    var previewExt = window.CardSheetExporter.extensionForFormat(
      window.CardSheetExporter.resolveEffectiveFormat(fmt, activeScan ? activeScan.originalExt : 'png', hasAlphaPreview)
    );
    el['filename-example'].textContent = previewStem + '.' + previewExt;

    var isOpaqueFormat = fmt === 'jpg' || fmt === 'jpeg' || fmt === 'bmp';
    if (state.shapeSettings.shape !== 'rect' && isOpaqueFormat) {
      el['shape-alpha-note'].textContent = 'Note: .' + fmt + ' does not support transparency — transparent corners will fill white. Switch to PNG, WebP, or Original.';
    } else {
      el['shape-alpha-note'].textContent = 'Rounded & Circle crops export with real transparency in PNG, WebP, and Original mode.';
    }
  }

  function renderModeChrome() {
    document.querySelectorAll('.mode-pill').forEach(function (pill) {
      pill.setAttribute('aria-selected', pill.dataset.mode === state.mode ? 'true' : 'false');
    });
    document.querySelectorAll('.mode-panel').forEach(function (panel) {
      panel.hidden = panel.dataset.panel !== state.mode;
    });

    var headings = {
      portrait: 'AI Portrait Frame',
      manual: 'Manual Crop Frame',
      pixel: 'Pixel / % Crop Preview',
      shape: 'Shape Cutout Preview'
    };
    el['preview-heading'].textContent = headings[state.mode];

    var hints = {
      portrait: 'Drag the frame or corners to refine head centering. Dashed box marks the detected face.',
      manual: state.manualSettings.scope === 'uniform'
        ? 'Drag the crop box or handles — uniform mode applies the same relative box to every file.'
        : 'Select any thumbnail above to adjust its individual crop box independently.',
      pixel: 'Shaded edges are trimmed; adjust exact pixel dimensions, anchor position, or % trim on the left.',
      shape: 'Drag inside the shape or pull corner handles to frame your subject inside the cutout.'
    };
    el['stage-hint'].textContent = hints[state.mode];
  }

  function renderScanStrip() {
    var container = el['scan-strip'];
    container.textContent = '';
    var count = state.scans.length;
    el['scans-count-label'].textContent = count + (count === 1 ? ' file' : ' files');

    state.scans.forEach(function (scan) {
      var tab = document.createElement('div');
      tab.className = 'scan-tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('tabindex', '0');
      tab.setAttribute('aria-selected', scan.id === state.activeScanId ? 'true' : 'false');

      var img = document.createElement('img');
      img.className = 'scan-tab-thumb';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = scan.thumbUrl;
      img.alt = '';
      tab.appendChild(img);

      var info = document.createElement('div');
      info.className = 'scan-tab-info';
      var name = document.createElement('span');
      name.className = 'scan-tab-name';
      name.textContent = scan.filename;
      name.title = scan.filename;

      var meta = document.createElement('span');
      meta.className = 'scan-tab-meta';
      if (state.mode === 'portrait') {
        var faceLabel = scan.faces === null ? 'pending' : (scan.faces.length ? scan.faces.length + ' face' : 'no face');
        meta.textContent = faceLabel + ' · ' + scan.width + '×' + scan.height;
      } else {
        meta.textContent = scan.width + '×' + scan.height + ' px';
      }
      info.appendChild(name);
      info.appendChild(meta);
      tab.appendChild(info);

      var removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'scan-tab-remove';
      removeBtn.setAttribute('aria-label', 'Remove ' + scan.filename);
      removeBtn.innerHTML = '<svg class="icon-xs" aria-hidden="true"><use href="#icon-close"/></svg>';
      removeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        removeScan(scan.id);
      });
      tab.appendChild(removeBtn);

      var selectScan = function () {
        if (state.activeScanId === scan.id) return;
        state.activeScanId = scan.id;
        renderAll();
      };
      tab.addEventListener('click', selectScan);
      tab.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectScan(); }
      });

      container.appendChild(tab);
    });
  }

  function renderStagePreview() {
    var scan = getActiveScan();
    el['scan-preview-body'].hidden = !state.previewOpen;
    el['collapse-preview-btn'].setAttribute('aria-expanded', state.previewOpen ? 'true' : 'false');
    el['collapse-preview-btn'].querySelector('span').textContent = state.previewOpen ? 'Hide' : 'Show';

    if (!scan || !state.previewOpen) return;

    var spec = buildCropSpec(scan, state.mode);
    el['active-scan-meta'].textContent = scan.width + ' × ' + scan.height + ' px → ' + spec.outW + ' × ' + spec.outH + ' px';

    if (state.mode === 'portrait') {
      var preset = window.CardSheetCrops.findPortraitPreset(state.portraitSettings.presetId);
      window.CardSheetStage.render({
        mode: 'portrait', scan: scan, rect: spec.rect, aspectRatio: preset.ratio,
        showGuides: state.portraitSettings.showGuides, faces: scan.faces,
        eyeTopPct: state.portraitSettings.eyeTopPct, facePct: state.portraitSettings.facePct,
        editable: true,
        onCommit: function (newRect) { scan.portraitRectOverride = newRect; renderCardsGrid(); updateExportUI(); }
      });
    } else if (state.mode === 'manual') {
      window.CardSheetStage.render({
        mode: 'manual', scan: scan, rect: spec.rect, aspectRatio: state.manualSettings.ratio,
        showGuides: state.manualSettings.showGuides, editable: true,
        onCommit: function (newRect) {
          var norm = window.CardSheetCrops.pixelToNormRect(newRect, scan.width, scan.height);
          if (state.manualSettings.scope === 'uniform') state.manualSettings.uniformRectNorm = norm;
          else scan.manualRectNorm = norm;
          renderCardsGrid(); updateExportUI();
        }
      });
    } else if (state.mode === 'pixel') {
      window.CardSheetStage.render({
        mode: 'pixel-percent', scan: scan, rect: spec.rect, aspectRatio: null, showGuides: false, editable: false
      });
    } else if (state.mode === 'shape') {
      window.CardSheetStage.render({
        mode: 'shape', scan: scan, rect: spec.rect, shape: state.shapeSettings.shape,
        radiusPct: state.shapeSettings.radiusPct, aspectRatio: state.shapeSettings.lockSquare ? 1 : null,
        showGuides: false, editable: true,
        onCommit: function (newRect) {
          scan.shapeRectNorm = window.CardSheetCrops.pixelToNormRect(newRect, scan.width, scan.height);
          renderCardsGrid(); updateExportUI();
        }
      });
    }
  }

  function renderCardsGrid() {
    var grid = el['cards-grid'];
    grid.textContent = '';

    var items = collectOutputMetas();
    el['cards-count-label'].textContent = items.length + (items.length === 1 ? ' item' : ' items');
    el['cards-empty-note'].hidden = items.length > 0;

    items.forEach(function (item) {
      var thumbSrc = buildLightweightThumb(item);

      var tile = document.createElement('article');
      tile.className = 'card-tile';

      var previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'card-preview-btn' + (item.hasAlpha ? ' has-alpha' : '');
      previewBtn.setAttribute('aria-label', 'Edit ' + item.filename + ' on stage');
      previewBtn.addEventListener('click', function () {
        state.activeScanId = item.scan.id;
        state.previewOpen = true;
        renderAll();
        el['stage-canvas'].scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      var img = document.createElement('img');
      img.className = 'card-preview-img';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = thumbSrc;
      img.alt = item.filename;
      previewBtn.appendChild(img);

      if (item.badgeText) {
        var badge = document.createElement('span');
        badge.className = 'card-badge-manual' + (item.badgeWarn ? ' card-badge-warn' : '');
        badge.textContent = item.badgeText;
        if (item.badgeTitle) badge.title = item.badgeTitle;
        previewBtn.appendChild(badge);
      }

      var editHint = document.createElement('span');
      editHint.className = 'card-edit-hint';
      editHint.innerHTML = '<svg class="icon-xs" aria-hidden="true"><use href="#icon-crop"/></svg> Edit on stage';
      previewBtn.appendChild(editHint);
      tile.appendChild(previewBtn);

      var body = document.createElement('div');
      body.className = 'card-body';

      var info = document.createElement('div');
      info.className = 'card-info';
      var nameRow = document.createElement('div');
      nameRow.className = 'card-name-row';

      var nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'card-name';
      nameBtn.textContent = item.stem;
      nameBtn.title = item.filename + ' (click to rename or change extension)';
      nameBtn.addEventListener('click', function () { startInlineRename(item, nameRow, nameBtn); });

      var extSelect = document.createElement('select');
      extSelect.className = 'card-ext-select' + (item.customFormat ? ' is-custom' : '');
      extSelect.title = 'Output file extension for this item';
      extSelect.setAttribute('aria-label', 'File extension for ' + item.stem);
      window.CardSheetExporter.SUPPORTED_FORMATS.forEach(function (fmt) {
        var opt = document.createElement('option');
        opt.value = fmt;
        opt.textContent = '.' + fmt;
        if (fmt === item.exportFormat) opt.selected = true;
        extSelect.appendChild(opt);
      });
      extSelect.addEventListener('change', function () {
        item.scan[item.mode + 'CustomFormat'] = extSelect.value;
        renderCardsGrid();
        showToast('Set ' + item.stem + ' to .' + extSelect.value);
      });

      nameRow.appendChild(nameBtn);
      nameRow.appendChild(extSelect);

      var dimsEl = document.createElement('span');
      dimsEl.className = 'card-dims';
      dimsEl.textContent = item.width + ' × ' + item.height + ' px' + (item.hasAlpha ? ' · transparent' : '');

      info.appendChild(nameRow);
      info.appendChild(dimsEl);
      body.appendChild(info);

      var actions = document.createElement('div');
      actions.className = 'card-actions';
      var left = document.createElement('div');
      left.className = 'card-actions-left';

      var rotBtn = document.createElement('button');
      rotBtn.type = 'button';
      rotBtn.className = 'icon-btn';
      rotBtn.title = 'Rotate 90° clockwise';
      rotBtn.setAttribute('aria-label', 'Rotate ' + item.filename + ' 90 degrees');
      rotBtn.innerHTML = '<svg class="icon-sm" aria-hidden="true"><use href="#icon-rotate"/></svg>';
      rotBtn.addEventListener('click', function () {
        var key = item.mode + 'Rotation';
        item.scan[key] = ((item.scan[key] || 0) + 90) % 360;
        renderCardsGrid();
      });

      var cropBtn = document.createElement('button');
      cropBtn.type = 'button';
      cropBtn.className = 'icon-btn';
      cropBtn.title = 'Re-crop on stage';
      cropBtn.setAttribute('aria-label', 'Re-crop ' + item.filename);
      cropBtn.innerHTML = '<svg class="icon-sm" aria-hidden="true"><use href="#icon-crop"/></svg>';
      cropBtn.addEventListener('click', function () {
        state.activeScanId = item.scan.id;
        state.previewOpen = true;
        renderAll();
        el['stage-canvas'].scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      var dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'icon-btn';
      dlBtn.title = 'Download this file';
      dlBtn.setAttribute('aria-label', 'Download ' + item.filename);
      dlBtn.innerHTML = '<svg class="icon-sm" aria-hidden="true"><use href="#icon-download"/></svg>';
      dlBtn.addEventListener('click', function () { downloadSingleItem(item); });

      left.appendChild(rotBtn);
      left.appendChild(cropBtn);
      left.appendChild(dlBtn);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn icon-btn-danger';
      delBtn.title = 'Delete';
      delBtn.setAttribute('aria-label', 'Delete ' + item.filename);
      delBtn.innerHTML = '<svg class="icon-sm" aria-hidden="true"><use href="#icon-trash"/></svg>';
      delBtn.addEventListener('click', function () { deleteItem(item); });

      actions.appendChild(left);
      actions.appendChild(delBtn);
      body.appendChild(actions);
      tile.appendChild(body);
      grid.appendChild(tile);
    });
  }

  function renderAll() {
    var hasScans = state.scans.length > 0;
    el['empty-state'].hidden = hasScans;
    el['loaded-workspace'].hidden = !hasScans;

    if (hasScans && !state.scans.some(function (s) { return s.id === state.activeScanId; })) {
      state.activeScanId = state.scans[0].id;
    }

    renderModeChrome();
    if (hasScans) {
      renderScanStrip();
      renderStagePreview();
      renderCardsGrid();
    }
    updateExportUI();
  }

  /* ========================================================================
     Item Mutations & Inline Rename
     ======================================================================== */

  function startInlineRename(item, nameRow, nameBtn) {
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'card-name-input';
    input.value = item.filename;
    input.setAttribute('aria-label', 'Edit filename and extension');

    var done = false;
    var finish = function (save) {
      if (done) return;
      done = true;
      if (save) {
        var parsed = window.CardSheetExporter.parseCustomFilename(input.value, item.defaultStem, item.exportFormat);
        item.scan[item.mode + 'CustomStem'] = parsed.stem === item.defaultStem ? null : parsed.stem;
        item.scan[item.mode + 'CustomFormat'] = parsed.format === item.exportFormat ? item.customFormat : parsed.format;
        if (!parsed.validExt && parsed.badExt) {
          showToast('Unsupported extension ' + parsed.badExt + '. Kept .' + item.exportFormat + '.');
        }
      }
      renderCardsGrid();
    };

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });

    nameRow.replaceChild(input, nameBtn);
    input.focus();
    var dot = input.value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  }

  function deleteItem(item) {
    item.scan[item.mode + 'Deleted'] = true;
    state.lastDeleted = { mode: item.mode, scanId: item.scan.id };
    renderAll();
    showToast('Removed ' + item.filename, 'Undo', function () {
      if (!state.lastDeleted) return;
      var target = state.scans.find(function (s) { return s.id === state.lastDeleted.scanId; });
      if (target) target[state.lastDeleted.mode + 'Deleted'] = false;
      state.lastDeleted = null;
      renderAll();
    });
  }

  function removeScan(scanId) {
    var idx = state.scans.findIndex(function (s) { return s.id === scanId; });
    if (idx < 0) return;
    var removed = state.scans.splice(idx, 1)[0];
    disposeScan(removed);
    if (state.activeScanId === scanId) {
      state.activeScanId = state.scans[0] ? state.scans[0].id : null;
    }
    renderAll();
  }

  /* ========================================================================
     Sequential Face Detection Queue
     ======================================================================== */

  async function ensureFacesDetected(scansList, force) {
    var targets = (scansList || state.scans).filter(function (s) { return force || s.faces === null; });
    if (!targets.length) return { done: 0, total: 0, cancelled: false };

    if (!state.aiReady) {
      setProgress({ visible: true, label: 'Loading local AI face detector…', detail: '' });
      var status = await window.CardSheetFaceAI.init();
      state.aiReady = true;
      state.aiEngineLabel = status.label;
      el['ai-status'].classList.remove('is-loading', 'is-error');
      el['ai-status'].classList.add('is-ready');
      el['ai-status-text'].textContent = status.engine === 'mediapipe' ? 'BlazeFace AI' : 'OpenCV Face';
      el['portrait-engine-badge'].textContent = status.engine === 'mediapipe' ? 'BlazeFace' : 'OpenCV';
    }

    if (force) {
      targets.forEach(function (s) {
        s.faces = null;
        s.portraitRectOverride = null;
      });
    }

    for (var i = 0; i < targets.length; i++) {
      var keepGoing = await checkBatchControl(i, targets.length);
      if (!keepGoing) return { done: i, total: targets.length, cancelled: true };

      var scan = targets[i];
      setProgress({
        visible: true,
        label: 'Detecting face in ' + scan.filename + '…',
        detail: (i + 1) + ' / ' + targets.length,
        value: i,
        max: targets.length
      });
      await yieldToUI();
      scan.faces = await window.CardSheetFaceAI.detectFaces(scan.previewCanvas, scan.width, scan.height);
    }
    return { done: targets.length, total: targets.length, cancelled: false };
  }

  async function switchMode(newMode) {
    if (state.mode === newMode) return;
    state.mode = newMode;
    if (!state.templateDirty) {
      state.exportSettings.template = MODE_DEFAULT_TEMPLATES[newMode] || '{name}';
      el['filename-template-input'].value = state.exportSettings.template;
    }
    renderAll();

    if (state.scans.length && newMode === 'portrait' && state.scans.some(function (s) { return s.faces === null; })) {
      state.processing = true;
      beginBatch();
      try {
        var r = await ensureFacesDetected(state.scans, false);
        if (r.cancelled) {
          showToast('Face detection cancelled — framed ' + r.done + ' of ' + r.total + ' photo(s).');
        } else {
          var foundCount = state.scans.filter(function (s) { return s.faces && s.faces.length > 0; }).length;
          showToast('Face detection complete · framed ' + foundCount + ' of ' + state.scans.length + ' photos.');
        }
      } catch (err) {
        showToast('Face detector error: ' + (err.message || err));
      } finally {
        endBatch();
        state.processing = false;
        setProgress({ visible: false });
        renderAll();
      }
    }
  }

  async function redetectAllFaces() {
    if (!state.scans.length || state.processing) return;
    state.processing = true;
    beginBatch();
    updateExportUI();
    try {
      var res = await ensureFacesDetected(state.scans, true);
      if (res.cancelled) {
        showToast('Cancelled — re-framed ' + res.done + ' of ' + res.total + ' photo(s).');
      } else {
        var found = state.scans.filter(function (s) { return s.faces && s.faces.length > 0; }).length;
        showToast('Re-framed ' + found + ' of ' + state.scans.length + ' photo(s).');
      }
    } catch (err) {
      showToast('Face detection failed: ' + (err.message || err));
    } finally {
      endBatch();
      state.processing = false;
      setProgress({ visible: false });
      renderAll();
    }
  }

  /* ========================================================================
     Sequential File Ingestion & Sample Portrait
     ======================================================================== */

  async function ingestFiles(fileList) {
    var files = Array.prototype.filter.call(fileList || [], window.CardSheetLoader.isSupportedFile);
    if (!files.length) {
      showToast('No supported images found. Use JPG, PNG, WebP, BMP, AVIF, or TIFF.');
      return;
    }

    state.processing = true;
    beginBatch();
    updateExportUI();

    var addedCount = 0;
    var facesFound = 0;
    var failed = [];
    var stoppedEarly = false;

    try {
      for (var i = 0; i < files.length; i++) {
        var keepGoing = await checkBatchControl(i, files.length);
        if (!keepGoing) { stoppedEarly = true; break; }

        var file = files[i];
        setProgress({
          visible: true,
          label: 'Processing ' + file.name + '…',
          detail: (i + 1) + ' / ' + files.length,
          value: i,
          max: files.length
        });
        await yieldToUI();

        try {
          var pages = await window.CardSheetLoader.loadImageFile(file);
          for (var p = 0; p < pages.length; p++) {
            var rec = createScanRecord(pages[p]);
            state.scans.push(rec);
            addedCount++;
            if (!state.activeScanId || (i === 0 && p === 0)) state.activeScanId = rec.id;

            if (state.mode === 'portrait') {
              if (!state.aiReady) {
                var st = await window.CardSheetFaceAI.init();
                state.aiReady = true;
                el['ai-status'].classList.remove('is-loading', 'is-error');
                el['ai-status'].classList.add('is-ready');
                el['ai-status-text'].textContent = st.engine === 'mediapipe' ? 'BlazeFace AI' : 'OpenCV Face';
                el['portrait-engine-badge'].textContent = st.engine === 'mediapipe' ? 'BlazeFace' : 'OpenCV';
              }
              rec.faces = await window.CardSheetFaceAI.detectFaces(rec.previewCanvas, rec.width, rec.height);
              if (rec.faces && rec.faces.length) facesFound++;
            }

            if (addedCount === 1 || addedCount % 2 === 0 || files.length <= 5) {
              renderAll();
            }
          }
        } catch (err) {
          failed.push(file.name);
        }
      }

      if (stoppedEarly) {
        showToast('Batch cancelled — processed ' + addedCount + ' of ' + files.length + ' file(s).');
      } else if (addedCount > 0) {
        if (state.mode === 'portrait') {
          showToast('Added ' + addedCount + ' photo(s) · detected face in ' + facesFound + '.');
        } else {
          showToast('Added ' + addedCount + ' image(s).');
        }
      }
      if (failed.length) {
        showToast('Skipped unreadable file(s): ' + failed.slice(0, 3).join(', '));
      }
    } catch (err) {
      showToast('Batch error: ' + (err.message || err));
    } finally {
      endBatch();
      state.processing = false;
      setProgress({ visible: false });
      renderAll();
    }
  }

  async function loadSamplePortrait() {
    if (state.processing) return;
    state.processing = true;
    updateExportUI();
    try {
      setProgress({ visible: true, label: 'Generating sample portrait…', detail: '' });
      await yieldToUI();
      var page = await window.CardSheetSample.createSamplePortrait();
      var rec = createScanRecord(page);
      state.scans.push(rec);
      state.activeScanId = rec.id;
      state.mode = 'portrait';
      if (!state.templateDirty) {
        state.exportSettings.template = MODE_DEFAULT_TEMPLATES.portrait;
        el['filename-template-input'].value = state.exportSettings.template;
      }
      await ensureFacesDetected([rec], false);
      showToast('Loaded sample portrait' + (rec.faces && rec.faces.length ? ' · face detected!' : ' · adjust frame manually.'));
    } catch (err) {
      showToast('Sample error: ' + (err.message || err));
    } finally {
      state.processing = false;
      setProgress({ visible: false });
      renderAll();
    }
  }

  /* ========================================================================
     Exports
     ======================================================================== */

  async function downloadSingleItem(item) {
    try {
      var blob = await encodeOutputToBlob(item, item.exportFormat, state.exportSettings.qualityPct);
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = item.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      showToast('Downloaded ' + item.filename);
    } catch (err) {
      showToast('Download failed: ' + (err.message || err));
    }
  }

  async function downloadZip() {
    var items = collectOutputMetas();
    if (!items.length || state.processing) return;

    state.processing = true;
    beginBatch();
    updateExportUI();

    try {
      var entries = items.map(function (it) {
        return {
          filename: it.filename,
          format: it.exportFormat,
          getBlob: function (fmt, q) { return encodeOutputToBlob(it, fmt, q); }
        };
      });

      var prefixMap = {
        portrait: 'id_portraits',
        manual: 'cropped_images',
        pixel: 'resized_crops',
        shape: 'shape_crops'
      };
      var res = await window.CardSheetExporter.downloadAllAsZip(entries, {
        format: state.exportSettings.format,
        qualityPct: state.exportSettings.qualityPct,
        zipPrefix: prefixMap[state.mode] || 'cropped_images',
        checkControl: checkBatchControl,
        onProgress: function (done, total, text) {
          setProgress({ visible: true, label: text, detail: done + ' / ' + total, value: done, max: total });
        }
      });
      if (res.cancelled) {
        showToast('ZIP export cancelled after ' + res.count + ' item(s).');
      } else {
        var kb = Math.round(res.bytes / 1024);
        var sizeStr = kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB';
        showToast('Downloaded ' + res.zipName + ' (' + res.count + ' files, ' + sizeStr + ')');
      }
    } catch (err) {
      showToast('ZIP export failed: ' + (err.message || err));
    } finally {
      endBatch();
      state.processing = false;
      setProgress({ visible: false });
      updateExportUI();
    }
  }

  /* ========================================================================
     UI Population & Event Wiring
     ======================================================================== */

  function populateDynamicControls() {
    var presetSel = el['portrait-preset-select'];
    presetSel.textContent = '';
    window.CardSheetCrops.PORTRAIT_PRESETS.forEach(function (p) {
      var opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label + ' — ' + p.w + '×' + p.h;
      if (p.id === state.portraitSettings.presetId) opt.selected = true;
      presetSel.appendChild(opt);
    });

    var chipWrap = el['manual-ratio-chips'];
    chipWrap.textContent = '';
    window.CardSheetCrops.MANUAL_RATIOS.forEach(function (r) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.textContent = r.label;
      btn.dataset.ratioId = r.id;
      btn.setAttribute('aria-pressed', r.id === state.manualSettings.ratioId ? 'true' : 'false');
      btn.addEventListener('click', function () {
        state.manualSettings.ratioId = r.id;
        state.manualSettings.ratio = r.ratio;
        chipWrap.querySelectorAll('.chip-btn').forEach(function (b) {
          b.setAttribute('aria-pressed', b.dataset.ratioId === r.id ? 'true' : 'false');
        });
        var scan = getActiveScan();
        if (scan) {
          var nextNorm = window.CardSheetCrops.defaultNormalizedRect(scan.width, scan.height, r.ratio);
          if (state.manualSettings.scope === 'uniform') state.manualSettings.uniformRectNorm = nextNorm;
          else scan.manualRectNorm = nextNorm;
          renderAll();
        }
      });
      chipWrap.appendChild(btn);
    });
  }

  function bindEvents() {
    el['batch-pause-btn'].addEventListener('click', function () {
      if (!batchControl.active) return;
      if (batchControl.paused) {
        batchControl.paused = false;
        el['batch-pause-btn'].textContent = 'Pause';
        if (batchControl.resumeFn) {
          var fn = batchControl.resumeFn;
          batchControl.resumeFn = null;
          fn();
        }
      } else {
        batchControl.paused = true;
        el['batch-pause-btn'].textContent = 'Resume';
        el['progress-label'].textContent = 'Pausing after current image…';
      }
    });

    el['batch-cancel-btn'].addEventListener('click', function () {
      if (!batchControl.active) return;
      batchControl.cancelled = true;
      batchControl.paused = false;
      el['batch-pause-btn'].disabled = true;
      el['batch-cancel-btn'].disabled = true;
      el['progress-label'].textContent = 'Cancelling after current image…';
      if (batchControl.resumeFn) {
        var fn = batchControl.resumeFn;
        batchControl.resumeFn = null;
        fn();
      }
    });

    document.querySelectorAll('.mode-pill').forEach(function (pill) {
      pill.addEventListener('click', function () { switchMode(pill.dataset.mode); });
    });

    var openPicker = function () { el['file-input'].click(); };
    el['hero-upload-btn'].addEventListener('click', openPicker);
    el['sidebar-upload-btn'].addEventListener('click', openPicker);
    el['add-more-btn'].addEventListener('click', openPicker);
    el['file-input'].addEventListener('change', function (e) {
      if (e.target.files && e.target.files.length) ingestFiles(e.target.files);
      e.target.value = '';
    });

    el['sample-portrait-btn'].addEventListener('click', loadSamplePortrait);

    el['clear-all-btn'].addEventListener('click', function () {
      state.lastDeleted = null;
      state.scans.forEach(disposeScan);
      state.scans = [];
      state.activeScanId = null;
      renderAll();
    });

    el['collapse-preview-btn'].addEventListener('click', function () {
      state.previewOpen = !state.previewOpen;
      renderStagePreview();
    });

    window.addEventListener('dragenter', function (e) {
      if (!e.dataTransfer || !Array.prototype.includes.call(e.dataTransfer.types, 'Files')) return;
      e.preventDefault();
      dragDepth++;
      el['window-drop-overlay'].hidden = false;
      el['empty-state'].classList.add('is-dragover');
      el['sidebar-upload-btn'].classList.add('is-dragover');
    });
    window.addEventListener('dragover', function (e) {
      if (!e.dataTransfer || !Array.prototype.includes.call(e.dataTransfer.types, 'Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', function (e) {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 || e.relatedTarget === null) {
        dragDepth = 0;
        el['window-drop-overlay'].hidden = true;
        el['empty-state'].classList.remove('is-dragover');
        el['sidebar-upload-btn'].classList.remove('is-dragover');
      }
    });
    window.addEventListener('drop', function (e) {
      e.preventDefault();
      dragDepth = 0;
      el['window-drop-overlay'].hidden = true;
      el['empty-state'].classList.remove('is-dragover');
      el['sidebar-upload-btn'].classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        ingestFiles(e.dataTransfer.files);
      }
    });

    // Portrait AI controls
    el['portrait-preset-select'].addEventListener('change', function () {
      var preset = window.CardSheetCrops.findPortraitPreset(el['portrait-preset-select'].value);
      state.portraitSettings.presetId = preset.id;
      state.portraitSettings.facePct = preset.facePct;
      state.portraitSettings.eyeTopPct = preset.eyeTopPct;
      el['face-zoom-slider'].value = String(preset.facePct);
      el['face-zoom-value'].textContent = preset.facePct + '%';
      syncRangeProgress(el['face-zoom-slider']);
      el['eye-height-slider'].value = String(preset.eyeTopPct);
      el['eye-height-value'].textContent = preset.eyeTopPct + '%';
      syncRangeProgress(el['eye-height-slider']);
      state.scans.forEach(function (s) { s.portraitRectOverride = null; });
      if (state.scans.length) renderAll();
    });
    el['face-zoom-slider'].addEventListener('input', function () {
      var val = Number(el['face-zoom-slider'].value);
      state.portraitSettings.facePct = val;
      el['face-zoom-value'].textContent = val + '%';
      syncRangeProgress(el['face-zoom-slider']);
      state.scans.forEach(function (s) { s.portraitRectOverride = null; });
      if (state.scans.length) { renderStagePreview(); scheduleGridRender(); }
    });
    el['eye-height-slider'].addEventListener('input', function () {
      var val = Number(el['eye-height-slider'].value);
      state.portraitSettings.eyeTopPct = val;
      el['eye-height-value'].textContent = val + '%';
      syncRangeProgress(el['eye-height-slider']);
      state.scans.forEach(function (s) { s.portraitRectOverride = null; });
      if (state.scans.length) { renderStagePreview(); scheduleGridRender(); }
    });
    el['portrait-resize-toggle'].addEventListener('change', function () {
      state.portraitSettings.resizeToPreset = el['portrait-resize-toggle'].checked;
      if (state.scans.length) { renderStagePreview(); renderCardsGrid(); }
    });
    el['portrait-guides-toggle'].addEventListener('change', function () {
      state.portraitSettings.showGuides = el['portrait-guides-toggle'].checked;
      if (state.scans.length) renderStagePreview();
    });
    el['redetect-faces-btn'].addEventListener('click', redetectAllFaces);

    // Manual Crop controls
    document.querySelectorAll('input[name="manualScope"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.manualSettings.scope = radio.value;
        el['manual-scope-hint'].textContent = radio.value === 'uniform'
          ? 'Drag the box on the first image to apply the same crop across your entire batch.'
          : 'Select any thumbnail above to adjust its individual crop box independently.';
        if (state.scans.length) renderAll();
      });
    });
    el['manual-guides-toggle'].addEventListener('change', function () {
      state.manualSettings.showGuides = el['manual-guides-toggle'].checked;
      if (state.scans.length) renderStagePreview();
    });
    el['manual-reset-btn'].addEventListener('click', function () {
      var scan = getActiveScan();
      if (!scan) return;
      var norm = window.CardSheetCrops.defaultNormalizedRect(scan.width, scan.height, state.manualSettings.ratio);
      if (state.manualSettings.scope === 'uniform') state.manualSettings.uniformRectNorm = norm;
      else scan.manualRectNorm = norm;
      renderAll();
    });

    // Pixel / % Crop controls
    document.querySelectorAll('input[name="pixelSubMode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.pixelSettings.subMode = radio.value;
        el['pixel-fields-wrap'].hidden = radio.value !== 'pixels';
        el['percent-fields-wrap'].hidden = radio.value !== 'percent';
        if (state.scans.length) { renderStagePreview(); renderCardsGrid(); }
      });
    });
    document.querySelectorAll('input[name="pixelFitMode"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.pixelSettings.fitMode = radio.value;
        if (state.scans.length) { renderStagePreview(); renderCardsGrid(); }
      });
    });
    el['pixel-w-input'].addEventListener('input', function () {
      state.pixelSettings.targetW = Math.max(16, Number(el['pixel-w-input'].value) || 600);
      if (state.scans.length) { renderStagePreview(); scheduleGridRender(); }
    });
    el['pixel-h-input'].addEventListener('input', function () {
      state.pixelSettings.targetH = Math.max(16, Number(el['pixel-h-input'].value) || 600);
      if (state.scans.length) { renderStagePreview(); scheduleGridRender(); }
    });
    el['anchor-grid'].querySelectorAll('.anchor-cell').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.pixelSettings.anchor = btn.dataset.anchor;
        el['anchor-grid'].querySelectorAll('.anchor-cell').forEach(function (b) {
          b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
        });
        if (state.scans.length) { renderStagePreview(); renderCardsGrid(); }
      });
    });
    var trimInputs = [
      { id: 'trim-top-input', key: 'trimTop' }, { id: 'trim-right-input', key: 'trimRight' },
      { id: 'trim-bottom-input', key: 'trimBottom' }, { id: 'trim-left-input', key: 'trimLeft' }
    ];
    trimInputs.forEach(function (t) {
      el[t.id].addEventListener('input', function () {
        var val = Math.max(0, Math.min(45, Number(el[t.id].value) || 0));
        if (el['percent-link-toggle'].checked) {
          trimInputs.forEach(function (other) {
            state.pixelSettings[other.key] = val;
            el[other.id].value = String(val);
          });
        } else {
          state.pixelSettings[t.key] = val;
        }
        if (state.scans.length) { renderStagePreview(); scheduleGridRender(); }
      });
    });

    // Shape Crop controls
    document.querySelectorAll('input[name="shapeType"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.shapeSettings.shape = radio.value;
        el['shape-radius-group'].hidden = radio.value !== 'rounded';
        if (radio.value === 'circle') {
          state.shapeSettings.lockSquare = true;
          el['shape-square-toggle'].checked = true;
        }
        if (state.scans.length) { renderStagePreview(); renderCardsGrid(); }
        updateExportUI();
      });
    });
    el['shape-radius-slider'].addEventListener('input', function () {
      var val = Number(el['shape-radius-slider'].value);
      state.shapeSettings.radiusPct = val;
      el['shape-radius-value'].textContent = val + '%';
      syncRangeProgress(el['shape-radius-slider']);
      if (state.scans.length) { renderStagePreview(); scheduleGridRender(); }
    });
    el['shape-square-toggle'].addEventListener('change', function () {
      state.shapeSettings.lockSquare = el['shape-square-toggle'].checked;
      if (state.scans.length) { renderStagePreview(); renderCardsGrid(); }
    });

    // Export controls
    el['format-select'].addEventListener('change', function () {
      state.exportSettings.format = el['format-select'].value;
      state.scans.forEach(function (scan) {
        ['portrait', 'manual', 'pixel', 'shape'].forEach(function (m) { scan[m + 'CustomFormat'] = null; });
      });
      if (state.scans.length) renderCardsGrid();
      updateExportUI();
    });
    el['quality-slider'].addEventListener('input', function () {
      var val = Number(el['quality-slider'].value);
      state.exportSettings.qualityPct = val;
      el['quality-value'].textContent = val + '%';
      syncRangeProgress(el['quality-slider']);
    });
    el['filename-template-input'].addEventListener('input', function () {
      state.templateDirty = true;
      state.exportSettings.template = el['filename-template-input'].value;
      if (state.scans.length) scheduleGridRender();
      updateExportUI();
    });
    document.querySelectorAll('[data-tpl]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.templateDirty = true;
        state.exportSettings.template = btn.dataset.tpl;
        el['filename-template-input'].value = btn.dataset.tpl;
        if (state.scans.length) renderCardsGrid();
        updateExportUI();
      });
    });

    el['export-zip-btn'].addEventListener('click', downloadZip);
    el['header-export-btn'].addEventListener('click', downloadZip);
    el['toast-close-btn'].addEventListener('click', hideToast);
  }

  function initEngines() {
    setProgress({
      visible: true,
      label: 'Initializing local OpenCV.js engine…',
      detail: '100% offline in your browser'
    });

    window.CardSheetDetector.waitForOpenCV().then(function () {
      state.cvReady = true;
      el['opencv-status'].classList.remove('is-loading', 'is-error');
      el['opencv-status'].classList.add('is-ready');
      el['opencv-status-text'].textContent = 'OpenCV ready';
      el['opencv-status'].title = 'OpenCV.js ready (offline face fallback & image rotation)';
      if (!state.processing) setProgress({ visible: false });
      updateExportUI();

      return window.CardSheetFaceAI.init();
    }).then(function (ai) {
      state.aiReady = true;
      state.aiEngineLabel = ai.label;
      el['ai-status'].classList.remove('is-loading', 'is-error');
      el['ai-status'].classList.add('is-ready');
      el['ai-status-text'].textContent = ai.engine === 'mediapipe' ? 'BlazeFace AI' : 'OpenCV Face';
      el['portrait-engine-badge'].textContent = ai.engine === 'mediapipe' ? 'BlazeFace' : 'OpenCV';
    }).catch(function (err) {
      if (!state.cvReady) {
        el['opencv-status'].classList.remove('is-loading', 'is-ready');
        el['opencv-status'].classList.add('is-error');
        el['opencv-status-text'].textContent = 'OpenCV error';
        setProgress({
          visible: true,
          label: 'OpenCV.js failed to load: ' + (err.message || err),
          detail: 'Check that vendor/opencv.js exists.'
        });
      } else {
        el['ai-status'].classList.remove('is-loading', 'is-ready');
        el['ai-status'].classList.add('is-error');
        el['ai-status-text'].textContent = 'Face AI unavailable';
      }
    });
  }

  function bootstrap() {
    cacheElements();
    populateDynamicControls();
    window.CardSheetStage.init(el['stage-canvas']);
    document.querySelectorAll('input[type="range"]').forEach(syncRangeProgress);
    bindEvents();
    renderAll();
    initEngines();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
