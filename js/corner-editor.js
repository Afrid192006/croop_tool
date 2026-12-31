(function (global) {
  'use strict';

  var dialog = null;
  var stageEl = null;
  var canvas = null;
  var ctx = null;
  var loupeCanvas = null;
  var loupeCtx = null;
  var previewCanvas = null;
  var previewDimsEl = null;
  var titleEl = null;
  var subtitleEl = null;
  var paddingSlider = null;
  var paddingValue = null;
  var rotateBtn = null;
  var resetBtn = null;
  var cancelBtn = null;
  var closeBtn = null;
  var applyBtn = null;
  var validationEl = null;
  var handleEls = [];

  var session = null;
  var displayScale = 1;
  var previewRaf = null;
  var resizeObserver = null;

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function clonePoints(pts) {
    return pts.map(function (p) { return { x: p.x, y: p.y }; });
  }

  function syncRangeProgress(input) {
    var min = parseFloat(input.min || '0');
    var max = parseFloat(input.max || '100');
    var val = parseFloat(input.value || '0');
    var pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--slider-progress', pct.toFixed(2) + '%');
  }

  function init() {
    dialog = document.getElementById('corner-dialog');
    stageEl = document.getElementById('editor-stage');
    canvas = document.getElementById('editor-canvas');
    ctx = canvas.getContext('2d');
    loupeCanvas = document.getElementById('editor-loupe');
    loupeCtx = loupeCanvas.getContext('2d');
    previewCanvas = document.getElementById('editor-preview-canvas');
    previewDimsEl = document.getElementById('editor-preview-dims');
    titleEl = document.getElementById('editor-title');
    subtitleEl = document.getElementById('editor-subtitle');
    paddingSlider = document.getElementById('editor-padding-slider');
    paddingValue = document.getElementById('editor-padding-value');
    rotateBtn = document.getElementById('editor-rotate-btn');
    resetBtn = document.getElementById('editor-reset-btn');
    cancelBtn = document.getElementById('editor-cancel-btn');
    closeBtn = document.getElementById('editor-close-btn');
    applyBtn = document.getElementById('editor-apply-btn');
    validationEl = document.getElementById('editor-validation');
    handleEls = Array.prototype.slice.call(dialog.querySelectorAll('.corner-handle'));

    // Light-dismiss fallback for browsers lacking HTMLDialogElement.closedBy
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      var outside = function (e) {
        var r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      var pressedOutside = false;
      dialog.addEventListener('pointerdown', function (e) {
        pressedOutside = outside(e);
      });
      dialog.addEventListener('pointerup', function (e) {
        if (pressedOutside && outside(e)) dialog.close();
      });
    }

    dialog.addEventListener('close', function () {
      dialog.returnValue = '';
      if (previewRaf) {
        cancelAnimationFrame(previewRaf);
        previewRaf = null;
      }
      loupeCanvas.hidden = true;
      if (session && session.ownsSourceCanvas && session.sourceCanvas) {
        window.CardSheetLoader.releaseCanvas(session.sourceCanvas);
      }
      session = null;
    });

    closeBtn.addEventListener('click', function () { dialog.close(); });
    cancelBtn.addEventListener('click', function () { dialog.close(); });

    paddingSlider.addEventListener('input', function () {
      syncRangeProgress(paddingSlider);
      paddingValue.textContent = paddingSlider.value + ' px';
      if (session) {
        session.paddingPx = Number(paddingSlider.value);
        drawStage();
        schedulePreview();
      }
    });

    rotateBtn.addEventListener('click', function () {
      if (!session) return;
      session.userRotation = (session.userRotation + 90) % 360;
      schedulePreview();
    });

    resetBtn.addEventListener('click', function () {
      if (!session) return;
      session.corners = clonePoints(session.resetCorners);
      session.userRotation = session.initialRotation;
      validationEl.hidden = true;
      drawStage();
      positionHandles();
      schedulePreview();
    });

    applyBtn.addEventListener('click', handleApply);

    handleEls.forEach(function (el, idx) {
      setupHandleInteractions(el, idx);
    });

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(function () {
        if (session && dialog.open) {
          layoutCanvas();
          drawStage();
          positionHandles();
        }
      });
      resizeObserver.observe(stageEl);
    }
  }

  function setupHandleInteractions(handleEl, cornerIdx) {
    var dragging = false;

    var onMove = function (e) {
      if (!dragging || !session) return;
      e.preventDefault();
      var rect = canvas.getBoundingClientRect();
      var imgX = clamp((e.clientX - rect.left) / displayScale, 0, session.scan.width);
      var imgY = clamp((e.clientY - rect.top) / displayScale, 0, session.scan.height);
      session.corners[cornerIdx] = { x: imgX, y: imgY };
      validationEl.hidden = true;
      drawStage(cornerIdx);
      positionHandles();
      drawLoupe(imgX, imgY);
      schedulePreview();
    };

    var onUp = function (e) {
      if (!dragging) return;
      dragging = false;
      handleEl.classList.remove('is-dragging');
      loupeCanvas.hidden = true;
      try {
        handleEl.releasePointerCapture(e.pointerId);
      } catch (_err) { /* ignore */ }
      if (session) drawStage();
    };

    handleEl.addEventListener('pointerdown', function (e) {
      if (!session) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      handleEl.classList.add('is-dragging');
      handleEl.focus();
      try {
        handleEl.setPointerCapture(e.pointerId);
      } catch (_err) { /* ignore */ }
      var pt = session.corners[cornerIdx];
      drawStage(cornerIdx);
      drawLoupe(pt.x, pt.y);
    });

    handleEl.addEventListener('pointermove', onMove);
    handleEl.addEventListener('pointerup', onUp);
    handleEl.addEventListener('pointercancel', onUp);

    // Keyboard support: arrow keys nudge 1px (Shift+Arrow nudges 10px)
    handleEl.addEventListener('keydown', function (e) {
      if (!session) return;
      var step = e.shiftKey ? 10 : 1;
      var dx = 0;
      var dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else return;

      e.preventDefault();
      var pt = session.corners[cornerIdx];
      pt.x = clamp(pt.x + dx, 0, session.scan.width);
      pt.y = clamp(pt.y + dy, 0, session.scan.height);
      validationEl.hidden = true;
      drawStage(cornerIdx);
      positionHandles();
      schedulePreview();
    });
  }

  function layoutCanvas() {
    if (!session) return;
    var scan = session.scan;
    var stageRect = stageEl.getBoundingClientRect();
    var maxW = Math.max(220, stageRect.width - 40);
    var maxH = Math.max(220, Math.min(window.innerHeight - 230, 620));
    displayScale = Math.min(maxW / scan.width, maxH / scan.height, 1.5);

    var cssW = Math.max(120, Math.round(scan.width * displayScale));
    var cssH = Math.max(120, Math.round(scan.height * displayScale));
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function positionHandles() {
    if (!session) return;
    var stageRect = stageEl.getBoundingClientRect();
    var canvasRect = canvas.getBoundingClientRect();
    var offsetX = canvasRect.left - stageRect.left;
    var offsetY = canvasRect.top - stageRect.top;

    for (var i = 0; i < 4; i++) {
      var pt = session.corners[i];
      var hx = offsetX + pt.x * displayScale;
      var hy = offsetY + pt.y * displayScale;
      handleEls[i].style.left = hx + 'px';
      handleEls[i].style.top = hy + 'px';
    }
  }

  function drawStage(activeCornerIdx) {
    if (!session) return;
    var scan = session.scan;
    var cssW = scan.width * displayScale;
    var cssH = scan.height * displayScale;

    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(session.sourceCanvas, 0, 0, cssW, cssH);

    // Draw dimmed scrim outside selected quad using evenodd fill
    var pts = session.corners.map(function (p) {
      return { x: p.x * displayScale, y: p.y * displayScale };
    });

    ctx.save();
    ctx.fillStyle = 'rgba(20, 26, 23, 0.48)';
    ctx.beginPath();
    ctx.rect(0, 0, cssW, cssH);
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    // Subtle dashed preview of expanded padding outline if padding > 0
    if (session.paddingPx > 0 && global.CardSheetDetector.isConvexQuad(session.corners)) {
      var ordered = global.CardSheetDetector.orderCorners(session.corners);
      var expanded = global.CardSheetDetector.expandCorners(ordered, session.paddingPx);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(expanded[0].x * displayScale, expanded[0].y * displayScale);
      for (var ep = 1; ep < 4; ep++) {
        ctx.lineTo(expanded[ep].x * displayScale, expanded[ep].y * displayScale);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // Crisp quad outline
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.stroke();

    ctx.strokeStyle = '#2e4a3d';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Faint alignment grid lines while actively dragging
    if (typeof activeCornerIdx === 'number') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = 1;
      for (var t = 1; t <= 2; t++) {
        var frac = t / 3;
        var topX = pts[0].x + (pts[1].x - pts[0].x) * frac;
        var topY = pts[0].y + (pts[1].y - pts[0].y) * frac;
        var botX = pts[3].x + (pts[2].x - pts[3].x) * frac;
        var botY = pts[3].y + (pts[2].y - pts[3].y) * frac;
        ctx.beginPath();
        ctx.moveTo(topX, topY);
        ctx.lineTo(botX, botY);
        ctx.stroke();

        var leftX = pts[0].x + (pts[3].x - pts[0].x) * frac;
        var leftY = pts[0].y + (pts[3].y - pts[0].y) * frac;
        var rightX = pts[1].x + (pts[2].x - pts[1].x) * frac;
        var rightY = pts[1].y + (pts[2].y - pts[1].y) * frac;
        ctx.beginPath();
        ctx.moveTo(leftX, leftY);
        ctx.lineTo(rightX, rightY);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawLoupe(imgX, imgY) {
    if (!session) return;
    var scan = session.scan;
    var size = loupeCanvas.width;
    var zoom = 2.6;
    var halfSample = size / (2 * zoom);

    loupeCanvas.hidden = false;
    loupeCtx.save();
    loupeCtx.clearRect(0, 0, size, size);
    loupeCtx.beginPath();
    loupeCtx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
    loupeCtx.clip();

    loupeCtx.fillStyle = session.bgMode === 'dark' ? '#18191a' : '#ffffff';
    loupeCtx.fillRect(0, 0, size, size);

    loupeCtx.drawImage(
      session.sourceCanvas,
      imgX - halfSample,
      imgY - halfSample,
      halfSample * 2,
      halfSample * 2,
      0,
      0,
      size,
      size
    );

    // Crosshair
    loupeCtx.strokeStyle = 'rgba(46, 74, 61, 0.85)';
    loupeCtx.lineWidth = 1.25;
    loupeCtx.beginPath();
    loupeCtx.moveTo(size / 2 - 14, size / 2);
    loupeCtx.lineTo(size / 2 + 14, size / 2);
    loupeCtx.moveTo(size / 2, size / 2 - 14);
    loupeCtx.lineTo(size / 2, size / 2 + 14);
    loupeCtx.stroke();
    loupeCtx.restore();

    // Position loupe cleanly near the handle without covering it
    var stageRect = stageEl.getBoundingClientRect();
    var canvasRect = canvas.getBoundingClientRect();
    var hx = (canvasRect.left - stageRect.left) + imgX * displayScale;
    var hy = (canvasRect.top - stageRect.top) + imgY * displayScale;

    var lx = hx + 28;
    var ly = hy - size - 24;
    if (lx + size > stageRect.width - 10) lx = hx - size - 28;
    if (ly < 10) ly = hy + 28;
    loupeCanvas.style.left = clamp(lx, 8, Math.max(8, stageRect.width - size - 8)) + 'px';
    loupeCanvas.style.top = clamp(ly, 8, Math.max(8, stageRect.height - size - 8)) + 'px';
  }

  function schedulePreview() {
    if (previewRaf) cancelAnimationFrame(previewRaf);
    previewRaf = requestAnimationFrame(function () {
      previewRaf = null;
      updateLivePreview();
    });
  }

  function updateLivePreview() {
    if (!session) return;
    var valid = global.CardSheetDetector.isConvexQuad(session.corners);
    var pCtx = previewCanvas.getContext('2d');
    if (!valid) {
      previewCanvas.width = 220;
      previewCanvas.height = 130;
      pCtx.clearRect(0, 0, 220, 130);
      previewDimsEl.textContent = 'Invalid quad';
      return;
    }

    try {
      var warped = global.CardSheetDetector.warpCard(session.sourceCanvas, session.corners, {
        paddingPx: session.paddingPx,
        bgMode: session.bgMode,
        autoRotateLandscape: session.autoRotateLandscape,
        userRotation: session.userRotation,
        maxDim: 480
      });
      previewCanvas.width = warped.width;
      previewCanvas.height = warped.height;
      pCtx.drawImage(warped.canvas, 0, 0);

      // Estimate full-resolution output dimensions for display
      var ordered = global.CardSheetDetector.orderCorners(session.corners);
      var padded = global.CardSheetDetector.expandCorners(ordered, session.paddingPx);
      var estW = Math.round(Math.max(
        Math.hypot(padded[1].x - padded[0].x, padded[1].y - padded[0].y),
        Math.hypot(padded[2].x - padded[3].x, padded[2].y - padded[3].y)
      ));
      var estH = Math.round(Math.max(
        Math.hypot(padded[3].x - padded[0].x, padded[3].y - padded[0].y),
        Math.hypot(padded[2].x - padded[1].x, padded[2].y - padded[1].y)
      ));
      var rot = session.userRotation;
      var autoSwap = session.autoRotateLandscape && estH > estW * 1.04;
      if (autoSwap) { var tmp = estW; estW = estH; estH = tmp; }
      if (rot === 90 || rot === 270) { var tmp2 = estW; estW = estH; estH = tmp2; }
      previewDimsEl.textContent = estW + ' × ' + estH + ' px';
    } catch (_err) {
      previewDimsEl.textContent = 'Preview unavailable';
    }
  }

  function handleApply() {
    if (!session) return;
    if (!global.CardSheetDetector.isConvexQuad(session.corners)) {
      validationEl.textContent = 'Corners must form a valid non-overlapping four-sided shape.';
      validationEl.hidden = false;
      return;
    }

    var ordered = global.CardSheetDetector.orderCorners(session.corners);
    var callback = session.onApply;
    var payload = {
      corners: ordered,
      paddingPx: session.paddingPx,
      userRotation: session.userRotation
    };
    dialog.close();
    if (typeof callback === 'function') callback(payload);
  }

  function open(opts) {
    if (!dialog) init();
    var scan = opts.scan;
    var sourceCanvas = opts.sourceCanvas || scan.canvas || scan.previewCanvas;
    var initialCorners = opts.corners ? clonePoints(opts.corners) : [
      { x: scan.width * 0.25, y: scan.height * 0.25 },
      { x: scan.width * 0.75, y: scan.height * 0.25 },
      { x: scan.width * 0.75, y: scan.height * 0.75 },
      { x: scan.width * 0.25, y: scan.height * 0.75 }
    ];
    var resetCorners = opts.autoCorners ? clonePoints(opts.autoCorners) : clonePoints(initialCorners);

    session = {
      scan: scan,
      sourceCanvas: sourceCanvas,
      ownsSourceCanvas: Boolean(opts.ownsSourceCanvas),
      corners: global.CardSheetDetector.orderCorners(initialCorners),
      resetCorners: global.CardSheetDetector.orderCorners(resetCorners),
      paddingPx: typeof opts.paddingPx === 'number' ? opts.paddingPx : 8,
      bgMode: opts.bgMode === 'dark' ? 'dark' : 'light',
      autoRotateLandscape: Boolean(opts.autoRotateLandscape),
      userRotation: Number(opts.userRotation) || 0,
      initialRotation: Number(opts.userRotation) || 0,
      onApply: opts.onApply
    };

    titleEl.textContent = opts.title || 'Adjust Card Corners';
    subtitleEl.textContent = opts.subtitle || 'Drag the four corner handles to fit the card edges, or use arrow keys when focused.';
    paddingSlider.value = String(session.paddingPx);
    paddingValue.textContent = session.paddingPx + ' px';
    syncRangeProgress(paddingSlider);
    validationEl.hidden = true;
    loupeCanvas.hidden = true;

    dialog.showModal();

    requestAnimationFrame(function () {
      layoutCanvas();
      drawStage();
      positionHandles();
      updateLivePreview();
    });
  }

  global.CardSheetEditor = {
    init: init,
    open: open
  };
})(window);
