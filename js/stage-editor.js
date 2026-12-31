(function (global) {
  'use strict';

  /**
   * Interactive live crop stage canvas for Portrait, Manual (Uniform/Individual),
   * Pixel/Percent, and Shape Crop modes.
   * Supports drag-to-move, 8-handle resize (with optional aspect lock), framing guides,
   * and live cutout masks.
   */

  var canvas = null;
  var ctx = null;
  var current = null; // { mode, scan, rect, aspectRatio, showGuides, shape, radiusPct, faces, eyeTopPct, facePct, editable, onChange }
  var displayScale = 1;
  var cssW = 1;
  var cssH = 1;
  var dragState = null; // { kind: 'move' | handle, startX, startY, startRect }
  var HANDLE_RADIUS = 8;

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function cloneRect(r) {
    return { x: r.x, y: r.y, w: r.w, h: r.h };
  }

  function getHandlePositions(r) {
    var x0 = r.x * displayScale;
    var y0 = r.y * displayScale;
    var x1 = (r.x + r.w) * displayScale;
    var y1 = (r.y + r.h) * displayScale;
    var mx = (x0 + x1) / 2;
    var my = (y0 + y1) / 2;
    return [
      { id: 'nw', x: x0, y: y0, cursor: 'nwse-resize' },
      { id: 'n',  x: mx, y: y0, cursor: 'ns-resize' },
      { id: 'ne', x: x1, y: y0, cursor: 'nesw-resize' },
      { id: 'e',  x: x1, y: my, cursor: 'ew-resize' },
      { id: 'se', x: x1, y: y1, cursor: 'nwse-resize' },
      { id: 's',  x: mx, y: y1, cursor: 'ns-resize' },
      { id: 'sw', x: x0, y: y1, cursor: 'nesw-resize' },
      { id: 'w',  x: x0, y: my, cursor: 'ew-resize' }
    ];
  }

  function hitTest(clientX, clientY) {
    if (!current || !current.editable || !current.rect) return null;
    var bcr = canvas.getBoundingClientRect();
    var px = clientX - bcr.left;
    var py = clientY - bcr.top;

    var handles = getHandlePositions(current.rect);
    var allowEdgeHandles = !current.aspectRatio;
    for (var i = 0; i < handles.length; i++) {
      var h = handles[i];
      if (!allowEdgeHandles && h.id.length === 1) continue;
      if (Math.hypot(px - h.x, py - h.y) <= 13) {
        return { kind: h.id, cursor: h.cursor };
      }
    }

    var rx = current.rect.x * displayScale;
    var ry = current.rect.y * displayScale;
    var rw = current.rect.w * displayScale;
    var rh = current.rect.h * displayScale;
    if (px >= rx && px <= rx + rw && py >= ry && py <= ry + rh) {
      return { kind: 'move', cursor: 'move' };
    }
    return null;
  }

  function applyDrag(kind, dxImg, dyImg) {
    var s = dragState.startRect;
    var imgW = current.scan.width;
    var imgH = current.scan.height;
    var ratio = current.aspectRatio || null;
    var minSize = 24;

    var nx = s.x;
    var ny = s.y;
    var nw = s.w;
    var nh = s.h;

    if (kind === 'move') {
      nx = clamp(s.x + dxImg, -s.w * 0.15, imgW - s.w * 0.85);
      ny = clamp(s.y + dyImg, -s.h * 0.15, imgH - s.h * 0.85);
      if (s.w <= imgW) nx = clamp(s.x + dxImg, 0, imgW - s.w);
      if (s.h <= imgH) ny = clamp(s.y + dyImg, 0, imgH - s.h);
      return { x: nx, y: ny, w: s.w, h: s.h };
    }

    // Resizing
    if (kind.indexOf('e') !== -1) nw = s.w + dxImg;
    if (kind.indexOf('s') !== -1) nh = s.h + dyImg;
    if (kind.indexOf('w') !== -1) { nw = s.w - dxImg; nx = s.x + dxImg; }
    if (kind.indexOf('n') !== -1) { nh = s.h - dyImg; ny = s.y + dyImg; }

    if (nw < minSize) {
      if (kind.indexOf('w') !== -1) nx -= (minSize - nw);
      nw = minSize;
    }
    if (nh < minSize) {
      if (kind.indexOf('n') !== -1) ny -= (minSize - nh);
      nh = minSize;
    }

    if (ratio) {
      // Derive constrained dimension from whichever axis moved further
      var dwRatio = Math.abs(nw - s.w) / Math.max(1, s.w);
      var dhRatio = Math.abs(nh - s.h) / Math.max(1, s.h);
      if (dwRatio >= dhRatio) {
        var nextH = nw / ratio;
        if (kind.indexOf('n') !== -1) ny = (s.y + s.h) - nextH;
        nh = nextH;
      } else {
        var nextW = nh * ratio;
        if (kind.indexOf('w') !== -1) nx = (s.x + s.w) - nextW;
        nw = nextW;
      }
      // Keep within reasonable image bounds
      var maxW = Math.min(imgW * 1.15, imgW);
      var maxH = Math.min(imgH * 1.15, imgH);
      if (current.mode === 'manual' || current.mode === 'shape') {
        if (nw > imgW) { nw = imgW; nh = nw / ratio; }
        if (nh > imgH) { nh = imgH; nw = nh * ratio; }
        nx = clamp(nx, 0, Math.max(0, imgW - nw));
        ny = clamp(ny, 0, Math.max(0, imgH - nh));
      } else {
        if (nw > maxW && nh > maxH) {
          nw = Math.min(nw, imgW * 1.25);
          nh = nw / ratio;
        }
      }
    } else {
      nx = clamp(nx, 0, imgW - minSize);
      ny = clamp(ny, 0, imgH - minSize);
      if (nx + nw > imgW) nw = imgW - nx;
      if (ny + nh > imgH) nh = imgH - ny;
    }

    return { x: nx, y: ny, w: Math.max(minSize, nw), h: Math.max(minSize, nh) };
  }

  function bindEvents() {
    canvas.addEventListener('pointerdown', function (e) {
      var hit = hitTest(e.clientX, e.clientY);
      if (!hit) return;
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (_err) { /* ignore */ }
      dragState = {
        kind: hit.kind,
        startX: e.clientX,
        startY: e.clientY,
        startRect: cloneRect(current.rect)
      };
      canvas.style.cursor = hit.cursor;
    });

    canvas.addEventListener('pointermove', function (e) {
      if (dragState && current) {
        e.preventDefault();
        var dxImg = (e.clientX - dragState.startX) / displayScale;
        var dyImg = (e.clientY - dragState.startY) / displayScale;
        current.rect = applyDrag(dragState.kind, dxImg, dyImg);
        draw();
        if (typeof current.onLiveChange === 'function') {
          current.onLiveChange(cloneRect(current.rect));
        }
        return;
      }
      var hit = hitTest(e.clientX, e.clientY);
      canvas.style.cursor = hit ? hit.cursor : 'default';
    });

    var endDrag = function (e) {
      if (!dragState) return;
      try { canvas.releasePointerCapture(e.pointerId); } catch (_err) { /* ignore */ }
      var finalRect = current ? cloneRect(current.rect) : null;
      var cb = current && current.onCommit;
      dragState = null;
      canvas.style.cursor = 'default';
      if (finalRect && typeof cb === 'function') {
        cb(finalRect);
      }
    };

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }

  function layout() {
    if (!current || !current.scan) return;
    var scan = current.scan;
    var parent = canvas.parentElement;
    var maxW = Math.max(240, (parent ? parent.clientWidth : 800) - 8);
    var maxH = 500;
    displayScale = Math.min(maxW / scan.width, maxH / scan.height, 1.35);
    cssW = Math.max(120, Math.round(scan.width * displayScale));
    cssH = Math.max(120, Math.round(scan.height * displayScale));
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function draw() {
    if (!current || !current.scan) return;
    var scan = current.scan;
    var r = current.rect;

    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(scan.previewCanvas || scan.canvas, 0, 0, cssW, cssH);

    if (!r) return;
    var rx = r.x * displayScale;
    var ry = r.y * displayScale;
    var rw = r.w * displayScale;
    var rh = r.h * displayScale;

    // Dimmed overlay outside the active crop shape
    ctx.save();
    ctx.fillStyle = 'rgba(20, 26, 23, 0.5)';
    ctx.beginPath();
    ctx.rect(0, 0, cssW, cssH);

    if (current.mode === 'shape' && current.shape === 'circle') {
      ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
    } else if (current.mode === 'shape' && current.shape === 'rounded' && current.radiusPct > 0) {
      var rad = (Math.min(rw, rh) * current.radiusPct) / 100;
      ctx.moveTo(rx + rad, ry);
      ctx.lineTo(rx + rw - rad, ry);
      ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rad);
      ctx.lineTo(rx + rw, ry + rh - rad);
      ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rad, ry + rh);
      ctx.lineTo(rx + rad, ry + rh);
      ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rad);
      ctx.lineTo(rx, ry + rad);
      ctx.quadraticCurveTo(rx, ry, rx + rad, ry);
      ctx.closePath();
    } else {
      ctx.rect(rx, ry, rw, rh);
    }
    ctx.fill('evenodd');
    ctx.restore();

    // Detected face box + keypoints in Portrait mode
    if (current.mode === 'portrait' && current.faces && current.faces.length) {
      var f = current.faces[0];
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        f.box.x * displayScale,
        f.box.y * displayScale,
        f.box.w * displayScale,
        f.box.h * displayScale
      );
      ctx.setLineDash([]);
      if (f.keypoints && f.keypoints.length) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        f.keypoints.slice(0, 6).forEach(function (kp) {
          ctx.beginPath();
          ctx.arc(kp.x * displayScale, kp.y * displayScale, 2.5, 0, Math.PI * 2);
          ctx.fill();
        });
      }
      ctx.restore();
    }

    // Active shape / crop border
    ctx.save();
    ctx.beginPath();
    if (current.mode === 'shape' && current.shape === 'circle') {
      ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
    } else if (current.mode === 'shape' && current.shape === 'rounded' && current.radiusPct > 0) {
      var rad2 = (Math.min(rw, rh) * current.radiusPct) / 100;
      ctx.moveTo(rx + rad2, ry);
      ctx.lineTo(rx + rw - rad2, ry);
      ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rad2);
      ctx.lineTo(rx + rw, ry + rh - rad2);
      ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rad2, ry + rh);
      ctx.lineTo(rx + rad2, ry + rh);
      ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rad2);
      ctx.lineTo(rx, ry + rad2);
      ctx.quadraticCurveTo(rx, ry, rx + rad2, ry);
      ctx.closePath();
    } else {
      ctx.rect(rx, ry, rw, rh);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = '#2e4a3d';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    // Framing guides: passport eye/chin/head lines OR rule-of-thirds
    if (current.showGuides) {
      ctx.save();
      if (current.mode === 'portrait') {
        var eyeY = ry + rh * ((current.eyeTopPct || 39) / 100);
        var crownY = ry + rh * 0.1;
        var chinY = Math.min(ry + rh * 0.9, eyeY + rh * ((current.facePct || 54) / 100) * 0.56);

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        // Center vertical axis
        ctx.beginPath();
        ctx.moveTo(rx + rw / 2, ry);
        ctx.lineTo(rx + rw / 2, ry + rh);
        ctx.stroke();
        // Crown & chin guide
        ctx.beginPath();
        ctx.moveTo(rx + rw * 0.15, crownY);
        ctx.lineTo(rx + rw * 0.85, crownY);
        ctx.moveTo(rx + rw * 0.15, chinY);
        ctx.lineTo(rx + rw * 0.85, chinY);
        ctx.stroke();

        // Eye line (solid subtle accent)
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(232, 244, 236, 0.92)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(rx + 6, eyeY);
        ctx.lineTo(rx + rw - 6, eyeY);
        ctx.stroke();

        // Subtle oval head silhouette guide
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.setLineDash([5, 5]);
        var ovalH = Math.max(20, chinY - crownY);
        var ovalW = ovalH * 0.72;
        ctx.beginPath();
        ctx.ellipse(rx + rw / 2, crownY + ovalH / 2, ovalW / 2, ovalH / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (current.mode === 'manual') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
        ctx.lineWidth = 1;
        for (var t = 1; t <= 2; t++) {
          var f = t / 3;
          ctx.beginPath();
          ctx.moveTo(rx + rw * f, ry);
          ctx.lineTo(rx + rw * f, ry + rh);
          ctx.moveTo(rx, ry + rh * f);
          ctx.lineTo(rx + rw, ry + rh * f);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Resize handles
    if (current.editable) {
      var handles = getHandlePositions(r);
      var allowEdges = !current.aspectRatio;
      ctx.save();
      for (var i = 0; i < handles.length; i++) {
        var h = handles[i];
        if (!allowEdges && h.id.length === 1) continue;
        var hx = clamp(h.x, HANDLE_RADIUS, Math.max(HANDLE_RADIUS, cssW - HANDLE_RADIUS));
        var hy = clamp(h.y, HANDLE_RADIUS, Math.max(HANDLE_RADIUS, cssH - HANDLE_RADIUS));
        ctx.beginPath();
        ctx.arc(hx, hy, HANDLE_RADIUS - 1, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = '#2e4a3d';
        ctx.stroke();
      }
      ctx.restore();
    }

    // Live pixel dimension pill
    var label = Math.round(r.w) + ' × ' + Math.round(r.h) + ' px';
    ctx.save();
    ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
    var tw = ctx.measureText(label).width;
    var bx = clamp(rx + 6, 4, Math.max(4, cssW - tw - 18));
    var by = ry > 26 ? ry - 24 : Math.min(cssH - 24, ry + 8);
    ctx.fillStyle = 'rgba(31, 36, 33, 0.82)';
    ctx.beginPath();
    ctx.roundRect(bx, by, tw + 12, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + 6, by + 10.5);
    ctx.restore();
  }

  function init(canvasEl) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');
    bindEvents();
  }

  function render(opts) {
    if (!canvas) return;
    current = opts;
    if (!opts || !opts.scan) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    layout();
    draw();
  }

  global.CardSheetStage = {
    init: init,
    render: render
  };
})(window);
