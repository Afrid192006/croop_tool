(function (global) {
  'use strict';

  var cvInstance = null;
  var DETECT_MAX_DIM = 1100;
  var MAX_OUTPUT_DIM = 4096;

  // Web Worker pool (single reusable worker for off-thread OpenCV detection on HTTP(S))
  var worker = null;
  var workerFailed = false;
  var workerReadyPromise = null;
  var workerReqSeq = 1;
  var workerPending = {};

  function canUseWorker() {
    var proto = global.location && global.location.protocol;
    return typeof global.Worker === 'function' && (proto === 'http:' || proto === 'https:');
  }

  function ensureWorker() {
    if (workerFailed || !canUseWorker()) return Promise.reject(new Error('Worker unavailable'));
    if (workerReadyPromise) return workerReadyPromise;

    workerReadyPromise = new Promise(function (resolve, reject) {
      try {
        worker = new Worker('js/opencv-worker.js');
      } catch (err) {
        workerFailed = true;
        reject(err);
        return;
      }

      var initTimer = setTimeout(function () {
        workerFailed = true;
        try { worker.terminate(); } catch (_e) { /* ignore */ }
        worker = null;
        reject(new Error('OpenCV worker timed out'));
      }, 20000);

      worker.onmessage = function (ev) {
        var msg = ev.data || {};
        if (msg.type === 'ready') {
          clearTimeout(initTimer);
          resolve(true);
        } else if (msg.type === 'init-error') {
          clearTimeout(initTimer);
          workerFailed = true;
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          worker = null;
          reject(new Error(msg.error || 'Worker init failed'));
        } else if (msg.type === 'detect-result' && workerPending[msg.reqId]) {
          var p = workerPending[msg.reqId];
          delete workerPending[msg.reqId];
          p.resolve(msg.result);
        } else if (msg.type === 'detect-error' && workerPending[msg.reqId]) {
          var pe = workerPending[msg.reqId];
          delete workerPending[msg.reqId];
          pe.reject(new Error(msg.error || 'Worker detection failed'));
        }
      };

      worker.onerror = function (err) {
        clearTimeout(initTimer);
        workerFailed = true;
        Object.keys(workerPending).forEach(function (k) {
          workerPending[k].reject(new Error('OpenCV worker crashed'));
          delete workerPending[k];
        });
        try { worker.terminate(); } catch (_e) { /* ignore */ }
        worker = null;
        reject(err);
      };

      worker.postMessage({ type: 'init' });
    });

    return workerReadyPromise;
  }

  function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function maskBytesToBlobUrl(maskBuffer, w, h) {
    if (!maskBuffer || !w || !h) return Promise.resolve(null);
    var src = new Uint8Array(maskBuffer);
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');
    var imgData = ctx.createImageData(w, h);
    var dst = imgData.data;
    for (var i = 0, p = 0; i < w * h; i++, p += 4) {
      var v = src[i];
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return new Promise(function (resolve) {
      c.toBlob(function (blob) {
        releaseCanvas(c);
        resolve(blob ? URL.createObjectURL(blob) : null);
      }, 'image/png');
    });
  }

  /**
   * Async card detection on a downscaled ~1100px proxy.
   * Uses the dedicated OpenCV Web Worker on HTTP(S) so the main thread never freezes,
   * and falls back cleanly to main-thread OpenCV on file://.
   * Returns { cards, strategy, strategyLabel, maskUrl }.
   */
  async function detectCardsAsync(sourceCanvas, settings) {
    var scaled = makeDownscaledCanvas(sourceCanvas, DETECT_MAX_DIM);
    var workCanvas = scaled.canvas;
    var scale = scaled.scale;
    var workW = workCanvas.width;
    var workH = workCanvas.height;

    if (canUseWorker() && !workerFailed) {
      try {
        await ensureWorker();
        var ctx = workCanvas.getContext('2d');
        var imgData = ctx.getImageData(0, 0, workW, workH);
        var reqId = workerReqSeq++;
        var buf = imgData.data.buffer;

        var res = await new Promise(function (resolve, reject) {
          workerPending[reqId] = { resolve: resolve, reject: reject };
          worker.postMessage({
            type: 'detect',
            reqId: reqId,
            width: workW,
            height: workH,
            scale: scale,
            buffer: buf,
            settings: settings
          }, [buf]);
        });

        var maskUrl = await maskBytesToBlobUrl(res.maskBuffer, res.maskWidth, res.maskHeight);
        return {
          cards: res.cards,
          strategy: res.strategy,
          strategyLabel: res.strategyLabel,
          maskUrl: maskUrl
        };
      } catch (_err) {
        // Fall through cleanly to main-thread fallback below
      } finally {
        releaseCanvas(workCanvas);
      }
    }

    // Main-thread fallback (file:// or worker unavailable)
    try {
      await waitForOpenCV();
      var syncRes = detectCards(sourceCanvas, settings);
      var syncMaskUrl = await new Promise(function (resolve) {
        if (!syncRes.maskCanvas) { resolve(null); return; }
        syncRes.maskCanvas.toBlob(function (blob) {
          releaseCanvas(syncRes.maskCanvas);
          resolve(blob ? URL.createObjectURL(blob) : null);
        }, 'image/png');
      });
      return {
        cards: syncRes.cards,
        strategy: syncRes.strategy,
        strategyLabel: syncRes.strategyLabel,
        maskUrl: syncMaskUrl
      };
    } finally {
      releaseCanvas(workCanvas);
    }
  }

  function hasOpenCVMat() {
    return Boolean(global.cv && typeof global.cv.Mat === 'function');
  }

  function waitForOpenCV(timeoutMs) {
    // Always resolve a plain boolean — never pass Emscripten's `cv` Module into Promise.resolve()
    // because cv.then() returns cv itself and causes an infinite Promise resolution microtask loop.
    if (cvInstance && typeof cvInstance.Mat === 'function') {
      return Promise.resolve(true);
    }
    if (hasOpenCVMat()) {
      cvInstance = global.cv;
      return Promise.resolve(true);
    }

    var limit = timeoutMs || 45000;
    return new Promise(function (resolve, reject) {
      var settled = false;
      var poll = null;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (poll) clearInterval(poll);
        reject(new Error('OpenCV.js initialization timed out.'));
      }, limit);

      var finish = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (poll) clearInterval(poll);
        cvInstance = global.cv;
        resolve(true);
      };

      var fail = function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (poll) clearInterval(poll);
        reject(err);
      };

      var tryFinish = function () {
        if (hasOpenCVMat()) {
          finish();
          return true;
        }
        return false;
      };

      if (global.__cvReadyPromise) {
        global.__cvReadyPromise.then(function () { tryFinish(); }, fail);
      }
      poll = setInterval(function () { tryFinish(); }, 60);
    });
  }

  function distance(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function normalizeVec(vx, vy) {
    var len = Math.hypot(vx, vy) || 1;
    return { x: vx / len, y: vy / len };
  }

  function polygonArea(pts) {
    var sum = 0;
    for (var i = 0; i < pts.length; i++) {
      var p1 = pts[i];
      var p2 = pts[(i + 1) % pts.length];
      sum += p1.x * p2.y - p2.x * p1.y;
    }
    return Math.abs(sum) / 2;
  }

  function isConvexQuad(pts) {
    if (!pts || pts.length !== 4) return false;
    var sign = 0;
    for (var i = 0; i < 4; i++) {
      var p0 = pts[i];
      var p1 = pts[(i + 1) % 4];
      var p2 = pts[(i + 2) % 4];
      var cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
      if (Math.abs(cross) < 1e-3) return false;
      var s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) return false;
    }
    return polygonArea(pts) > 400;
  }

  function orderCorners(rawPts) {
    var cx = 0;
    var cy = 0;
    for (var i = 0; i < 4; i++) {
      cx += rawPts[i].x;
      cy += rawPts[i].y;
    }
    cx /= 4;
    cy /= 4;

    var sorted = rawPts.map(function (p) {
      return { x: p.x, y: p.y, angle: Math.atan2(p.y - cy, p.x - cx) };
    }).sort(function (a, b) { return a.angle - b.angle; });

    var tlIdx = 0;
    var bestSum = Infinity;
    for (var j = 0; j < 4; j++) {
      var s = sorted[j].x + sorted[j].y;
      if (s < bestSum) { bestSum = s; tlIdx = j; }
    }

    var ordered = [];
    for (var k = 0; k < 4; k++) {
      var pt = sorted[(tlIdx + k) % 4];
      ordered.push({ x: pt.x, y: pt.y });
    }
    return ordered;
  }

  function rotatedRectCorners(rect) {
    var angleRad = (rect.angle * Math.PI) / 180;
    var cosA = Math.cos(angleRad);
    var sinA = Math.sin(angleRad);
    var hw = rect.size.width / 2;
    var hh = rect.size.height / 2;
    var cx = rect.center.x;
    var cy = rect.center.y;
    return [
      { x: cx - hw * cosA + hh * sinA, y: cy - hw * sinA - hh * cosA },
      { x: cx + hw * cosA + hh * sinA, y: cy + hw * sinA - hh * cosA },
      { x: cx + hw * cosA - hh * sinA, y: cy + hw * sinA + hh * cosA },
      { x: cx - hw * cosA - hh * sinA, y: cy - hw * sinA + hh * cosA }
    ];
  }

  function expandCorners(corners, paddingPx) {
    var p = Number(paddingPx) || 0;
    if (p <= 0) {
      return corners.map(function (pt) { return { x: pt.x, y: pt.y }; });
    }
    var tl = corners[0], tr = corners[1], br = corners[2], bl = corners[3];
    var uTop = normalizeVec(tr.x - tl.x, tr.y - tl.y);
    var uBot = normalizeVec(br.x - bl.x, br.y - bl.y);
    var uLeft = normalizeVec(bl.x - tl.x, bl.y - tl.y);
    var uRight = normalizeVec(br.x - tr.x, br.y - tr.y);
    return [
      { x: tl.x - uTop.x * p - uLeft.x * p, y: tl.y - uTop.y * p - uLeft.y * p },
      { x: tr.x + uTop.x * p - uRight.x * p, y: tr.y + uTop.y * p - uRight.y * p },
      { x: br.x + uBot.x * p + uRight.x * p, y: br.y + uBot.y * p + uRight.y * p },
      { x: bl.x - uBot.x * p + uLeft.x * p, y: bl.y - uBot.y * p + uLeft.y * p }
    ];
  }

  function quadStats(corners) {
    var cx = 0, cy = 0, minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < 4; i++) {
      cx += corners[i].x;
      cy += corners[i].y;
      if (corners[i].y < minY) minY = corners[i].y;
      if (corners[i].y > maxY) maxY = corners[i].y;
    }
    return { cx: cx / 4, cy: cy / 4, bboxH: maxY - minY };
  }

  function sortCardsReadingOrder(cards) {
    var items = cards.map(function (card) {
      return { card: card, stats: quadStats(card.corners) };
    }).sort(function (a, b) { return a.stats.cy - b.stats.cy; });

    var rows = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var placed = false;
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        var threshold = Math.min(row.avgH, item.stats.bboxH) * 0.5;
        if (Math.abs(item.stats.cy - row.avgCy) <= threshold) {
          row.items.push(item);
          var n = row.items.length;
          row.avgCy = row.items.reduce(function (s, x) { return s + x.stats.cy; }, 0) / n;
          row.avgH = row.items.reduce(function (s, x) { return s + x.stats.bboxH; }, 0) / n;
          placed = true;
          break;
        }
      }
      if (!placed) {
        rows.push({ avgCy: item.stats.cy, avgH: item.stats.bboxH, items: [item] });
      }
    }

    rows.sort(function (a, b) { return a.avgCy - b.avgCy; });
    var result = [];
    rows.forEach(function (row) {
      row.items.sort(function (a, b) { return a.stats.cx - b.stats.cx; });
      row.items.forEach(function (entry) { result.push(entry.card); });
    });
    return result;
  }

  function makeDownscaledCanvas(sourceCanvas, maxDim) {
    var w = sourceCanvas.width;
    var h = sourceCanvas.height;
    var scale = Math.min(1, maxDim / Math.max(w, h));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    var ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, c.width, c.height);
    return { canvas: c, scale: scale };
  }

  function rotateCanvas(sourceCanvas, degrees) {
    var norm = ((degrees % 360) + 360) % 360;
    if (norm === 0) return sourceCanvas;
    var w = sourceCanvas.width;
    var h = sourceCanvas.height;
    var swap = norm === 90 || norm === 270;
    var out = document.createElement('canvas');
    out.width = swap ? h : w;
    out.height = swap ? w : h;
    var ctx = out.getContext('2d');
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate((norm * Math.PI) / 180);
    ctx.drawImage(sourceCanvas, -w / 2, -h / 2);
    return out;
  }

  /* ========================================================================
     Multi-Strategy Card Detection Helpers (pure Mat ops, zero leaks)
     ======================================================================== */

  function medianOf(arr) {
    if (!arr.length) return 240;
    arr.sort(function (a, b) { return a - b; });
    var mid = Math.floor(arr.length / 2);
    return arr.length % 2 ? arr[mid] : Math.round((arr[mid - 1] + arr[mid]) / 2);
  }

  /**
   * Sample the outer page band (slightly inset from the 1% bezel to avoid black scanner glass edges)
   * to estimate the sheet's true background RGB and grayscale brightness.
   */
  function estimateBackgroundColor(rgbaData, w, h) {
    var rs = [], gs = [], bs = [], grays = [];
    var insetX = Math.max(4, Math.round(w * 0.025));
    var insetY = Math.max(4, Math.round(h * 0.025));
    var stepX = Math.max(4, Math.round(w / 40));
    var stepY = Math.max(4, Math.round(h / 40));

    var pushPx = function (x, y) {
      var idx = (y * w + x) * 4;
      var r = rgbaData[idx], g = rgbaData[idx + 1], b = rgbaData[idx + 2];
      rs.push(r); gs.push(g); bs.push(b);
      grays.push(Math.round(0.299 * r + 0.587 * g + 0.114 * b));
    };

    for (var x = insetX; x < w - insetX; x += stepX) {
      pushPx(x, insetY);
      pushPx(x, h - 1 - insetY);
    }
    for (var y = insetY; y < h - insetY; y += stepY) {
      pushPx(insetX, y);
      pushPx(w - 1 - insetX, y);
    }

    return {
      r: medianOf(rs),
      g: medianOf(gs),
      b: medianOf(bs),
      gray: medianOf(grays)
    };
  }

  /**
   * Build a foreground mask based on per-pixel max RGB distance from the sampled page background.
   * Highlights pastel/white-ish colored ID cards on white scanner paper much better than grayscale alone.
   */
  function buildBgDistanceMask(cv, rgbaData, w, h, bg, diffThreshold) {
    var out = new Uint8Array(w * h);
    var br = bg.r, bgG = bg.g, bb = bg.b;
    var thr = Math.max(6, Math.min(120, diffThreshold));
    for (var i = 0, p = 0; i < w * h; i++, p += 4) {
      var dr = Math.abs(rgbaData[p] - br);
      var dg = Math.abs(rgbaData[p + 1] - bgG);
      var db = Math.abs(rgbaData[p + 2] - bb);
      var d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
      out[i] = d >= thr ? 255 : 0;
    }
    return cv.matFromArray(h, w, cv.CV_8UC1, out);
  }

  /**
   * Clear ultra-thin solid scanner-lid border strips along the outermost rim of a binary mask
   * so dark flatbed frame edges don't weld every card into a single full-page contour.
   */
  function clearThinEdgeRim(maskMat, thickness) {
    var w = maskMat.cols;
    var h = maskMat.rows;
    var t = Math.max(2, Math.min(14, thickness || 6));
    var d = maskMat.data;
    // Check if an outer edge is heavily lit (> 60% white foreground => scanner bezel border!)
    var isSolidBar = function (coords) {
      var hits = 0;
      for (var i = 0; i < coords.length; i++) if (d[coords[i]] > 0) hits++;
      return hits / Math.max(1, coords.length) > 0.55;
    };

    // Sample top/bottom/left/right outermost 2px strip
    var top = [], bot = [], left = [], right = [];
    for (var x = 0; x < w; x += 2) {
      top.push(x);
      bot.push((h - 1) * w + x);
    }
    for (var y = 0; y < h; y += 2) {
      left.push(y * w);
      right.push(y * w + (w - 1));
    }

    var clearTop = isSolidBar(top);
    var clearBot = isSolidBar(bot);
    var clearLeft = isSolidBar(left);
    var clearRight = isSolidBar(right);

    for (var ty = 0; ty < t; ty++) {
      if (clearTop) for (var cx = 0; cx < w; cx++) d[ty * w + cx] = 0;
      if (clearBot) for (var cx2 = 0; cx2 < w; cx2++) d[(h - 1 - ty) * w + cx2] = 0;
    }
    for (var tx = 0; tx < t; tx++) {
      if (clearLeft) for (var cy = 0; cy < h; cy++) d[cy * w + tx] = 0;
      if (clearRight) for (var cy2 = 0; cy2 < h; cy2++) d[cy2 * w + (w - 1 - tx)] = 0;
    }
  }

  /**
   * Extract and filter card candidate rectangles from a binary foreground mask Mat.
   */
  function extractCandidates(cv, maskMat, scale, minRatio, maxRatio) {
    var workW = maskMat.cols;
    var workH = maskMat.rows;
    var pageArea = workW * workH;
    var contours = null;
    var hierarchy = null;
    var cards = [];

    try {
      contours = new cv.MatVector();
      hierarchy = new cv.Mat();
      cv.findContours(maskMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

      for (var i = 0; i < contours.size(); i++) {
        var cnt = contours.get(i);
        try {
          var contourArea = cv.contourArea(cnt);
          if (contourArea < pageArea * minRatio * 0.35) continue;

          var rect = cv.minAreaRect(cnt);
          var rw = rect.size.width;
          var rh = rect.size.height;
          if (rw < 22 || rh < 22) continue;

          var longSide = Math.max(rw, rh);
          var shortSide = Math.min(rw, rh);
          // Reject super thin edge strips or long hairline scanner streaks
          if (longSide / shortSide > 6.5) continue;

          var rectArea = rw * rh;
          var areaRatio = rectArea / pageArea;
          if (areaRatio < minRatio || areaRatio > maxRatio) continue;

          var fillRatio = contourArea / Math.max(1, rectArea);
          if (fillRatio < 0.42) continue;

          var workCorners = orderCorners(rotatedRectCorners(rect));
          var fullCorners = workCorners.map(function (pt) {
            return { x: pt.x / scale, y: pt.y / scale };
          });

          cards.push({
            corners: fullCorners,
            autoCorners: fullCorners.map(function (pt) { return { x: pt.x, y: pt.y }; }),
            areaRatio: areaRatio,
            fillRatio: fillRatio,
            aspect: longSide / shortSide
          });
        } finally {
          cnt.delete();
        }
      }
    } finally {
      if (contours) contours.delete();
      if (hierarchy) hierarchy.delete();
    }

    return sortCardsReadingOrder(cards);
  }

  /**
   * Score how strongly a candidate set resembles genuine ID cards / photos on a sheet.
   */
  function scoreCandidateSet(cards) {
    if (!cards || !cards.length) return -1;
    var score = 0;
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      // Base reward per distinct detected card (capped gently to avoid rewarding fragmented text!)
      var cardScore = 10;
      // Strongly reward rectangular card solidity
      if (c.fillRatio >= 0.85) cardScore += 12;
      else if (c.fillRatio >= 0.7) cardScore += 7;
      else if (c.fillRatio >= 0.55) cardScore += 2;
      else cardScore -= 5;

      // Reward typical ID card / photo aspect ratios (1.15 - 2.0)
      if (c.aspect >= 1.15 && c.aspect <= 2.05) cardScore += 6;
      else if (c.aspect <= 2.6) cardScore += 2;
      else cardScore -= 4;

      // Penalize giant near-page blobs if alternatives exist
      if (c.areaRatio > 0.82) cardScore -= 8;
      // Reward comfortably sized cards
      else if (c.areaRatio >= 0.04 && c.areaRatio <= 0.45) cardScore += 4;

      score += cardScore;
    }
    // Discourage noisy over-segmentation (> 14 fragments)
    if (cards.length > 14) score -= (cards.length - 14) * 8;
    return score;
  }

  function applyMorphCleanup(cv, inputMat, openSize, closeSize, dilateIter) {
    var openK = null, closeK = null, dilK = null;
    var tmp = new cv.Mat();
    var out = new cv.Mat();
    try {
      if (openSize > 0) {
        openK = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(openSize, openSize));
        cv.morphologyEx(inputMat, tmp, cv.MORPH_OPEN, openK);
      } else {
        inputMat.copyTo(tmp);
      }

      if (dilateIter > 0) {
        dilK = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
        cv.dilate(tmp, tmp, dilK, new cv.Point(-1, -1), dilateIter);
      }

      if (closeSize > 0) {
        var k = closeSize % 2 === 0 ? closeSize + 1 : closeSize;
        closeK = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, k));
        cv.morphologyEx(tmp, out, cv.MORPH_CLOSE, closeK);
      } else {
        tmp.copyTo(out);
      }
      return out;
    } finally {
      if (openK) openK.delete();
      if (closeK) closeK.delete();
      if (dilK) dilK.delete();
      tmp.delete();
    }
  }

  function fillOuterContours(cv, maskMat) {
    var filled = cv.Mat.zeros(maskMat.rows, maskMat.cols, cv.CV_8UC1);
    var contours = null;
    var hierarchy = null;
    try {
      contours = new cv.MatVector();
      hierarchy = new cv.Mat();
      cv.findContours(maskMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      for (var i = 0; i < contours.size(); i++) {
        var cnt = contours.get(i);
        var area = 0;
        var ok = false;
        try {
          var br = cv.boundingRect(cnt);
          // Skip tiny speck contours immediately without full area calculation
          if (br.width >= 16 && br.height >= 16) {
            area = cv.contourArea(cnt);
            ok = area >= 120;
          }
        } finally {
          cnt.delete();
        }
        if (ok) {
          cv.drawContours(filled, contours, i, new cv.Scalar(255), cv.FILLED);
        }
      }
      return filled;
    } finally {
      if (contours) contours.delete();
      if (hierarchy) hierarchy.delete();
    }
  }

  /**
   * Core multi-strategy card detection.
   * `settings.method`: 'auto' | 'threshold' | 'edges' | 'adaptive'
   */
  function detectCards(sourceCanvas, settings) {
    var cv = cvInstance || global.cv;
    if (!cv || typeof cv.Mat !== 'function') {
      throw new Error('OpenCV.js is not ready yet.');
    }

    var opts = settings || {};
    var method = opts.method || 'auto';
    var bgMode = opts.bgMode === 'dark' ? 'dark' : 'light';
    var threshold = Math.max(0, Math.min(255, Number(opts.threshold)));
    var minRatio = Math.max(0.002, (Number(opts.minAreaPct) || 1.5) / 100);
    var maxRatio = Math.min(0.995, (Number(opts.maxAreaPct) || 96) / 100);

    var scaled = makeDownscaledCanvas(sourceCanvas, DETECT_MAX_DIM);
    var workCanvas = scaled.canvas;
    var scale = scaled.scale;
    var workW = workCanvas.width;
    var workH = workCanvas.height;
    var rimThickness = Math.max(4, Math.round(Math.max(workW, workH) * 0.01));

    var baseClose = Math.max(5, Math.min(11, Math.round(Math.max(workW, workH) / 150)));
    if (baseClose % 2 === 0) baseClose += 1;
    var wideClose = Math.max(13, Math.min(23, Math.round(Math.max(workW, workH) / 72)));
    if (wideClose % 2 === 0) wideClose += 1;

    var src = null, gray = null, blurred = null;
    var rgbaBytes = null;
    var maskCanvas = document.createElement('canvas');
    maskCanvas.width = workW;
    maskCanvas.height = workH;

    var bestResult = { cards: [], strategy: 'threshold', strategyLabel: 'Threshold', score: -1, maskData: null };

    var consider = function (label, key, maskMat, isPreferred) {
      var found = extractCandidates(cv, maskMat, scale, minRatio, maxRatio);
      var sc = scoreCandidateSet(found);
      if (isPreferred && found.length > 0) sc += 3;
      if (sc > bestResult.score || (bestResult.cards.length === 0 && found.length > 0)) {
        bestResult = {
          cards: found,
          strategy: key,
          strategyLabel: label,
          score: sc,
          maskData: new Uint8Array(maskMat.data)
        };
      } else if (!bestResult.maskData) {
        bestResult.maskData = new Uint8Array(maskMat.data);
      }
    };

    try {
      src = cv.imread(workCanvas);
      rgbaBytes = new Uint8Array(src.data);
      gray = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      blurred = new cv.Mat();
      cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);

      var runThresholdPass = function (thrValue, label, preferred) {
        var bin = new cv.Mat();
        var cleaned = null;
        try {
          var tType = bgMode === 'light' ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY;
          cv.threshold(blurred, bin, thrValue, 255, tType);
          clearThinEdgeRim(bin, rimThickness);
          cleaned = applyMorphCleanup(cv, bin, 3, baseClose, 0);
          consider(label, 'threshold', cleaned, preferred);
        } finally {
          bin.delete();
          if (cleaned) cleaned.delete();
        }
      };

      var runAutoBgPass = function () {
        var bg = estimateBackgroundColor(rgbaBytes, workW, workH);
        var distMask = null, cleaned = null;
        try {
          // Adaptive color delta: lower sensitivity slightly on noisier backgrounds
          distMask = buildBgDistanceMask(cv, rgbaBytes, workW, workH, bg, 18);
          clearThinEdgeRim(distMask, rimThickness);
          cleaned = applyMorphCleanup(cv, distMask, 3, wideClose, 0);
          consider('Auto background (RGB ' + bg.gray + ')', 'auto-bg', cleaned, false);
        } finally {
          if (distMask) distMask.delete();
          if (cleaned) cleaned.delete();
        }
      };

      var runAdaptivePass = function () {
        var adap = new cv.Mat();
        var cleaned = null;
        try {
          var block = Math.max(21, Math.min(51, Math.round(Math.max(workW, workH) / 28)));
          if (block % 2 === 0) block += 1;
          var tType = bgMode === 'light' ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY;
          cv.adaptiveThreshold(blurred, adap, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, tType, block, 8);
          clearThinEdgeRim(adap, rimThickness);
          cleaned = applyMorphCleanup(cv, adap, 3, baseClose + 4, 0);
          consider('Adaptive lighting', 'adaptive', cleaned, false);
        } finally {
          adap.delete();
          if (cleaned) cleaned.delete();
        }
      };

      var runEdgesPass = function () {
        var edges = new cv.Mat();
        var closed = null;
        var filled = null;
        try {
          // Subtle Canny thresholds pick up faint white-on-white card edge shadows
          cv.Canny(blurred, edges, 18, 60);
          clearThinEdgeRim(edges, rimThickness);
          closed = applyMorphCleanup(cv, edges, 0, baseClose + 4, 2);
          filled = fillOuterContours(cv, closed);
          consider('Edge detection', 'edges', filled, false);
        } finally {
          edges.delete();
          if (closed) closed.delete();
          if (filled) filled.delete();
        }
      };

      if (method === 'threshold') {
        runThresholdPass(threshold, 'Threshold (' + threshold + ')', true);
      } else if (method === 'adaptive') {
        runAdaptivePass();
      } else if (method === 'edges') {
        runEdgesPass();
      } else {
        // 'auto': run user threshold first; short-circuit when it already finds crisp, solid cards
        runThresholdPass(threshold, 'Threshold (' + threshold + ')', true);
        var strongHit = bestResult.cards.length >= 1 &&
          bestResult.cards.length <= 12 &&
          bestResult.cards.every(function (c) { return c.fillRatio >= 0.84 && c.areaRatio <= 0.8; });
        if (!strongHit) {
          runAutoBgPass();
          var bgStrong = bestResult.cards.length >= 1 &&
            bestResult.cards.length <= 12 &&
            bestResult.cards.every(function (c) { return c.fillRatio >= 0.82 && c.areaRatio <= 0.82; });
          if (!bgStrong) {
            runAdaptivePass();
            runEdgesPass();
          }
        }
      }

      // Paint winning strategy mask onto maskCanvas for the optional Mask overlay
      if (bestResult.maskData) {
        var maskMat = cv.matFromArray(workH, workW, cv.CV_8UC1, bestResult.maskData);
        try {
          cv.imshow(maskCanvas, maskMat);
        } finally {
          maskMat.delete();
        }
      }
    } finally {
      if (src) src.delete();
      if (gray) gray.delete();
      if (blurred) blurred.delete();
    }

    return {
      cards: bestResult.cards,
      strategy: bestResult.strategy,
      strategyLabel: bestResult.strategyLabel,
      maskCanvas: maskCanvas
    };
  }

  /**
   * Note: Node test helper exposes low-level detectFromRgba so real-world test sheets
   * can be benchmarked without a browser DOM canvas.
   */
  function detectFromRgbaForTest(rgba, workW, workH, settings) {
    var cv = cvInstance || global.cv;
    var opts = settings || {};
    var bgMode = opts.bgMode === 'dark' ? 'dark' : 'light';
    var threshold = Math.max(0, Math.min(255, Number(opts.threshold)));
    var minRatio = Math.max(0.002, (Number(opts.minAreaPct) || 1.5) / 100);
    var maxRatio = Math.min(0.995, (Number(opts.maxAreaPct) || 96) / 100);
    var rimThickness = Math.max(4, Math.round(Math.max(workW, workH) * 0.01));
    var baseClose = Math.max(5, Math.min(11, Math.round(Math.max(workW, workH) / 150)));
    if (baseClose % 2 === 0) baseClose += 1;
    var wideClose = Math.max(13, Math.min(23, Math.round(Math.max(workW, workH) / 72)));
    if (wideClose % 2 === 0) wideClose += 1;

    var src = cv.matFromArray(workH, workW, cv.CV_8UC4, rgba);
    var gray = new cv.Mat();
    var blurred = new cv.Mat();
    var best = { cards: [], strategyLabel: 'Threshold', score: -1 };
    var consider = function (label, maskMat, preferred) {
      var found = extractCandidates(cv, maskMat, 1, minRatio, maxRatio);
      var sc = scoreCandidateSet(found);
      if (preferred && found.length > 0) sc += 3;
      if (sc > best.score || (best.cards.length === 0 && found.length > 0)) {
        best = { cards: found, strategyLabel: label, score: sc };
      }
    };
    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);

      var b1 = new cv.Mat();
      cv.threshold(blurred, b1, threshold, 255, bgMode === 'light' ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY);
      clearThinEdgeRim(b1, rimThickness);
      var c1 = applyMorphCleanup(cv, b1, 3, baseClose, 0);
      consider('Threshold (' + threshold + ')', c1, true);
      b1.delete(); c1.delete();

      var bg = estimateBackgroundColor(rgba, workW, workH);
      var b2 = buildBgDistanceMask(cv, rgba, workW, workH, bg, 18);
      clearThinEdgeRim(b2, rimThickness);
      var c2 = applyMorphCleanup(cv, b2, 3, wideClose, 0);
      consider('Auto background (RGB ' + bg.gray + ')', c2, false);
      b2.delete(); c2.delete();

      var block = Math.max(21, Math.min(51, Math.round(Math.max(workW, workH) / 28)));
      if (block % 2 === 0) block += 1;
      var b3 = new cv.Mat();
      cv.adaptiveThreshold(blurred, b3, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, bgMode === 'light' ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY, block, 8);
      clearThinEdgeRim(b3, rimThickness);
      var c3 = applyMorphCleanup(cv, b3, 3, baseClose + 4, 0);
      consider('Adaptive lighting', c3, false);
      b3.delete(); c3.delete();

      var e4 = new cv.Mat();
      cv.Canny(blurred, e4, 18, 60);
      clearThinEdgeRim(e4, rimThickness);
      var c4 = applyMorphCleanup(cv, e4, 0, baseClose + 4, 2);
      var f4 = fillOuterContours(cv, c4);
      consider('Edge detection', f4, false);
      e4.delete(); c4.delete(); f4.delete();
    } finally {
      src.delete(); gray.delete(); blurred.delete();
    }
    return best;
  }

  function warpCard(sourceCanvas, corners, options) {
    var cv = cvInstance || global.cv;
    if (!cv || typeof cv.Mat !== 'function') {
      throw new Error('OpenCV.js is not ready yet.');
    }

    var opts = options || {};
    var paddingPx = Number(opts.paddingPx) || 0;
    var bgMode = opts.bgMode === 'dark' ? 'dark' : 'light';
    var autoRotate = Boolean(opts.autoRotateLandscape);
    var userRotation = ((Number(opts.userRotation) || 0) % 360 + 360) % 360;
    var maxDim = opts.maxDim || MAX_OUTPUT_DIM;

    var ordered = orderCorners(corners);
    var padded = expandCorners(ordered, paddingPx);

    var outW = Math.round(Math.max(distance(padded[0], padded[1]), distance(padded[3], padded[2])));
    var outH = Math.round(Math.max(distance(padded[0], padded[3]), distance(padded[1], padded[2])));
    outW = Math.max(16, outW);
    outH = Math.max(16, outH);

    if (Math.max(outW, outH) > maxDim) {
      var capScale = maxDim / Math.max(outW, outH);
      outW = Math.max(16, Math.round(outW * capScale));
      outH = Math.max(16, Math.round(outH * capScale));
    }

    var minX = Math.floor(Math.min(padded[0].x, padded[1].x, padded[2].x, padded[3].x)) - 4;
    var minY = Math.floor(Math.min(padded[0].y, padded[1].y, padded[2].y, padded[3].y)) - 4;
    var maxX = Math.ceil(Math.max(padded[0].x, padded[1].x, padded[2].x, padded[3].x)) + 4;
    var maxY = Math.ceil(Math.max(padded[0].y, padded[1].y, padded[2].y, padded[3].y)) + 4;

    var roiW = Math.max(16, maxX - minX);
    var roiH = Math.max(16, maxY - minY);
    var roiCanvas = document.createElement('canvas');
    roiCanvas.width = roiW;
    roiCanvas.height = roiH;
    var roiCtx = roiCanvas.getContext('2d');
    roiCtx.fillStyle = bgMode === 'dark' ? '#18191a' : '#ffffff';
    roiCtx.fillRect(0, 0, roiW, roiH);

    var sx0 = Math.max(0, minX);
    var sy0 = Math.max(0, minY);
    var sx1 = Math.min(sourceCanvas.width, maxX);
    var sy1 = Math.min(sourceCanvas.height, maxY);
    if (sx1 > sx0 && sy1 > sy0) {
      roiCtx.drawImage(
        sourceCanvas,
        sx0, sy0, sx1 - sx0, sy1 - sy0,
        sx0 - minX, sy0 - minY, sx1 - sx0, sy1 - sy0
      );
    }

    var localSrcPts = [];
    for (var i = 0; i < 4; i++) {
      localSrcPts.push(padded[i].x - minX, padded[i].y - minY);
    }
    var dstPts = [0, 0, outW, 0, outW, outH, 0, outH];

    var srcMat = null, dstMat = null, srcTri = null, dstTri = null, M = null;
    var outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;

    try {
      srcMat = cv.imread(roiCanvas);
      dstMat = new cv.Mat();
      srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, localSrcPts);
      dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, dstPts);
      M = cv.getPerspectiveTransform(srcTri, dstTri);

      var fillScalar = bgMode === 'dark'
        ? new cv.Scalar(24, 25, 26, 255)
        : new cv.Scalar(255, 255, 255, 255);

      cv.warpPerspective(srcMat, dstMat, M, new cv.Size(outW, outH), cv.INTER_CUBIC, cv.BORDER_CONSTANT, fillScalar);
      cv.imshow(outCanvas, dstMat);
    } finally {
      if (srcMat) srcMat.delete();
      if (dstMat) dstMat.delete();
      if (srcTri) srcTri.delete();
      if (dstTri) dstTri.delete();
      if (M) M.delete();
    }

    var baseCanvas = outCanvas;
    var autoRotated = false;
    if (autoRotate && baseCanvas.height > baseCanvas.width * 1.04) {
      baseCanvas = rotateCanvas(baseCanvas, 90);
      autoRotated = true;
    }

    var finalCanvas = userRotation ? rotateCanvas(baseCanvas, userRotation) : baseCanvas;
    return {
      canvas: finalCanvas,
      baseCanvas: baseCanvas,
      autoRotated: autoRotated,
      width: finalCanvas.width,
      height: finalCanvas.height
    };
  }

  /**
   * Warp a card from the full-resolution canvas directly into a compressed Blob + ~250px thumbnail Blob URL,
   * immediately releasing all temporary canvases so large batches keep RAM minimal.
   */
  async function warpCardToBlobs(sourceCanvas, corners, options) {
    var warped = warpCard(sourceCanvas, corners, options);
    var thumbCanvas = null;
    try {
      var fullBlob = await new Promise(function (resolve, reject) {
        warped.canvas.toBlob(function (b) {
          if (b) resolve(b);
          else reject(new Error('Failed to compress cropped card.'));
        }, 'image/png');
      });

      var maxEdge = 250;
      var scale = Math.min(1, maxEdge / Math.max(warped.width, warped.height));
      thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = Math.max(1, Math.round(warped.width * scale));
      thumbCanvas.height = Math.max(1, Math.round(warped.height * scale));
      var tCtx = thumbCanvas.getContext('2d');
      tCtx.imageSmoothingEnabled = true;
      tCtx.imageSmoothingQuality = 'high';
      tCtx.drawImage(warped.canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);

      var thumbUrl = await new Promise(function (resolve, reject) {
        thumbCanvas.toBlob(function (b) {
          if (b) resolve(URL.createObjectURL(b));
          else reject(new Error('Failed to create card thumbnail.'));
        }, 'image/jpeg', 0.8);
      });

      return {
        blob: fullBlob,
        thumbUrl: thumbUrl,
        width: warped.width,
        height: warped.height,
        autoRotated: warped.autoRotated
      };
    } finally {
      if (warped.canvas !== warped.baseCanvas) releaseCanvas(warped.canvas);
      releaseCanvas(warped.baseCanvas);
      releaseCanvas(thumbCanvas);
    }
  }

  global.CardSheetDetector = {
    waitForOpenCV: waitForOpenCV,
    isReady: function () { return Boolean(cvInstance && typeof cvInstance.Mat === 'function'); },
    isWorkerActive: function () { return canUseWorker() && !workerFailed; },
    orderCorners: orderCorners,
    expandCorners: expandCorners,
    isConvexQuad: isConvexQuad,
    polygonArea: polygonArea,
    rotateCanvas: rotateCanvas,
    sortCardsReadingOrder: sortCardsReadingOrder,
    detectCards: detectCards,
    detectCardsAsync: detectCardsAsync,
    warpCard: warpCard,
    warpCardToBlobs: warpCardToBlobs,
    _detectFromRgbaForTest: detectFromRgbaForTest
  };
})(window);
