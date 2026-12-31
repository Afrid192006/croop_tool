/* ==========================================================================
   CardSheet OpenCV.js Web Worker
   Runs heavy contour detection off the main UI thread so large batches never
   freeze the browser, with explicit .delete() cleanup in finally blocks.
   ========================================================================== */
'use strict';

var cvReady = false;

function initWorkerOpenCV() {
  if (cvReady) return Promise.resolve(true);
  return new Promise(function (resolve, reject) {
    var settled = false;
    var poll = null;
    var timeout = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (poll) clearInterval(poll);
      reject(new Error('Worker OpenCV initialization timed out.'));
    }, 30000);

    var finish = function () {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (poll) clearInterval(poll);
      cvReady = true;
      resolve(true);
    };

    self.Module = {
      onRuntimeInitialized: function () {
        finish();
      }
    };

    try {
      importScripts('../vendor/opencv.js');
    } catch (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (poll) clearInterval(poll);
      reject(err);
      return;
    }

    poll = setInterval(function () {
      if (self.cv && typeof self.cv.Mat === 'function') finish();
    }, 50);
  });
}

function medianOf(arr) {
  if (!arr.length) return 240;
  arr.sort(function (a, b) { return a - b; });
  var mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : Math.round((arr[mid - 1] + arr[mid]) / 2);
}

function orderCorners(rawPts) {
  var cx = 0, cy = 0;
  for (var i = 0; i < 4; i++) { cx += rawPts[i].x; cy += rawPts[i].y; }
  cx /= 4; cy /= 4;
  var sorted = rawPts.map(function (p) {
    return { x: p.x, y: p.y, angle: Math.atan2(p.y - cy, p.x - cx) };
  }).sort(function (a, b) { return a.angle - b.angle; });
  var tlIdx = 0, bestSum = Infinity;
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
  var rad = (rect.angle * Math.PI) / 180;
  var cosA = Math.cos(rad), sinA = Math.sin(rad);
  var hw = rect.size.width / 2, hh = rect.size.height / 2;
  var cx = rect.center.x, cy = rect.center.y;
  return [
    { x: cx - hw * cosA + hh * sinA, y: cy - hw * sinA - hh * cosA },
    { x: cx + hw * cosA + hh * sinA, y: cy + hw * sinA - hh * cosA },
    { x: cx + hw * cosA - hh * sinA, y: cy + hw * sinA + hh * cosA },
    { x: cx - hw * cosA - hh * sinA, y: cy - hw * sinA + hh * cosA }
  ];
}

function sortCardsReadingOrder(cards) {
  var items = cards.map(function (card) {
    var cx = 0, cy = 0, minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < 4; i++) {
      cx += card.corners[i].x; cy += card.corners[i].y;
      if (card.corners[i].y < minY) minY = card.corners[i].y;
      if (card.corners[i].y > maxY) maxY = card.corners[i].y;
    }
    return { card: card, cx: cx / 4, cy: cy / 4, bboxH: maxY - minY };
  }).sort(function (a, b) { return a.cy - b.cy; });

  var rows = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i], placed = false;
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      if (Math.abs(item.cy - row.avgCy) <= Math.min(row.avgH, item.bboxH) * 0.5) {
        row.items.push(item);
        var n = row.items.length;
        row.avgCy = row.items.reduce(function (s, x) { return s + x.cy; }, 0) / n;
        row.avgH = row.items.reduce(function (s, x) { return s + x.bboxH; }, 0) / n;
        placed = true;
        break;
      }
    }
    if (!placed) rows.push({ avgCy: item.cy, avgH: item.bboxH, items: [item] });
  }

  rows.sort(function (a, b) { return a.avgCy - b.avgCy; });
  var result = [];
  rows.forEach(function (row) {
    row.items.sort(function (a, b) { return a.cx - b.cx; });
    row.items.forEach(function (entry) { result.push(entry.card); });
  });
  return result;
}

function estimateBackgroundColor(rgbaData, w, h) {
  var rs = [], gs = [], bs = [], grays = [];
  var ix = Math.max(4, Math.round(w * 0.025)), iy = Math.max(4, Math.round(h * 0.025));
  var sx = Math.max(4, Math.round(w / 40)), sy = Math.max(4, Math.round(h / 40));
  var pushPx = function (x, y) {
    var idx = (y * w + x) * 4;
    var r = rgbaData[idx], g = rgbaData[idx + 1], b = rgbaData[idx + 2];
    rs.push(r); gs.push(g); bs.push(b);
    grays.push(Math.round(0.299 * r + 0.587 * g + 0.114 * b));
  };
  for (var x = ix; x < w - ix; x += sx) { pushPx(x, iy); pushPx(x, h - 1 - iy); }
  for (var y = iy; y < h - iy; y += sy) { pushPx(ix, y); pushPx(w - 1 - ix, y); }
  return { r: medianOf(rs), g: medianOf(gs), b: medianOf(bs), gray: medianOf(grays) };
}

function buildBgDistanceMask(cv, rgbaData, w, h, bg, thr) {
  var out = new Uint8Array(w * h);
  var br = bg.r, bgG = bg.g, bb = bg.b;
  for (var i = 0, p = 0; i < w * h; i++, p += 4) {
    var dr = Math.abs(rgbaData[p] - br);
    var dg = Math.abs(rgbaData[p + 1] - bgG);
    var db = Math.abs(rgbaData[p + 2] - bb);
    var d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
    out[i] = d >= thr ? 255 : 0;
  }
  return cv.matFromArray(h, w, cv.CV_8UC1, out);
}

function clearThinEdgeRim(maskMat, thickness) {
  var w = maskMat.cols, h = maskMat.rows, t = Math.max(2, Math.min(14, thickness || 6));
  var d = maskMat.data;
  var solid = function (coords) {
    var hits = 0;
    for (var i = 0; i < coords.length; i++) if (d[coords[i]] > 0) hits++;
    return hits / Math.max(1, coords.length) > 0.55;
  };
  var top = [], bot = [], left = [], right = [];
  for (var x = 0; x < w; x += 2) { top.push(x); bot.push((h - 1) * w + x); }
  for (var y = 0; y < h; y += 2) { left.push(y * w); right.push(y * w + (w - 1)); }
  var cT = solid(top), cB = solid(bot), cL = solid(left), cR = solid(right);
  for (var ty = 0; ty < t; ty++) {
    if (cT) for (var cx = 0; cx < w; cx++) d[ty * w + cx] = 0;
    if (cB) for (var cx2 = 0; cx2 < w; cx2++) d[(h - 1 - ty) * w + cx2] = 0;
  }
  for (var tx = 0; tx < t; tx++) {
    if (cL) for (var cy = 0; cy < h; cy++) d[cy * w + tx] = 0;
    if (cR) for (var cy2 = 0; cy2 < h; cy2++) d[cy2 * w + (w - 1 - tx)] = 0;
  }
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
  var contours = null, hierarchy = null;
  try {
    contours = new cv.MatVector();
    hierarchy = new cv.Mat();
    cv.findContours(maskMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (var i = 0; i < contours.size(); i++) {
      var cnt = contours.get(i), ok = false;
      try {
        var br = cv.boundingRect(cnt);
        if (br.width >= 16 && br.height >= 16) ok = cv.contourArea(cnt) >= 120;
      } finally {
        cnt.delete();
      }
      if (ok) cv.drawContours(filled, contours, i, new cv.Scalar(255), cv.FILLED);
    }
    return filled;
  } finally {
    if (contours) contours.delete();
    if (hierarchy) hierarchy.delete();
  }
}

function extractCandidates(cv, maskMat, scale, minRatio, maxRatio) {
  var workW = maskMat.cols, workH = maskMat.rows, pageArea = workW * workH;
  var contours = null, hierarchy = null, cards = [];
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
        var rw = rect.size.width, rh = rect.size.height;
        if (rw < 22 || rh < 22) continue;
        var longSide = Math.max(rw, rh), shortSide = Math.min(rw, rh);
        if (longSide / shortSide > 6.5) continue;
        var rectArea = rw * rh, areaRatio = rectArea / pageArea;
        if (areaRatio < minRatio || areaRatio > maxRatio) continue;
        var fillRatio = contourArea / Math.max(1, rectArea);
        if (fillRatio < 0.42) continue;
        var fullCorners = orderCorners(rotatedRectCorners(rect)).map(function (pt) {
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

function scoreCandidateSet(cards) {
  if (!cards || !cards.length) return -1;
  var score = 0;
  for (var i = 0; i < cards.length; i++) {
    var c = cards[i], cs = 10;
    if (c.fillRatio >= 0.85) cs += 12;
    else if (c.fillRatio >= 0.7) cs += 7;
    else if (c.fillRatio >= 0.55) cs += 2;
    else cs -= 5;
    if (c.aspect >= 1.15 && c.aspect <= 2.05) cs += 6;
    else if (c.aspect <= 2.6) cs += 2;
    else cs -= 4;
    if (c.areaRatio > 0.82) cs -= 8;
    else if (c.areaRatio >= 0.04 && c.areaRatio <= 0.45) cs += 4;
    score += cs;
  }
  if (cards.length > 14) score -= (cards.length - 14) * 8;
  return score;
}

function runDetect(payload) {
  var cv = self.cv;
  var w = payload.width, h = payload.height, scale = payload.scale;
  var rgba = new Uint8Array(payload.buffer);
  var opts = payload.settings || {};
  var method = opts.method || 'auto';
  var bgMode = opts.bgMode === 'dark' ? 'dark' : 'light';
  var threshold = Math.max(0, Math.min(255, Number(opts.threshold)));
  var minRatio = Math.max(0.002, (Number(opts.minAreaPct) || 1.5) / 100);
  var maxRatio = Math.min(0.995, (Number(opts.maxAreaPct) || 96) / 100);

  var rimThickness = Math.max(4, Math.round(Math.max(w, h) * 0.01));
  var baseClose = Math.max(5, Math.min(11, Math.round(Math.max(w, h) / 150)));
  if (baseClose % 2 === 0) baseClose += 1;
  var wideClose = Math.max(13, Math.min(23, Math.round(Math.max(w, h) / 72)));
  if (wideClose % 2 === 0) wideClose += 1;

  var src = null, gray = null, blurred = null;
  var best = { cards: [], strategy: 'threshold', strategyLabel: 'Threshold', score: -1, maskBytes: null };

  var consider = function (label, key, maskMat, preferred) {
    var found = extractCandidates(cv, maskMat, scale, minRatio, maxRatio);
    var sc = scoreCandidateSet(found);
    if (preferred && found.length > 0) sc += 3;
    if (sc > best.score || (best.cards.length === 0 && found.length > 0)) {
      best = {
        cards: found,
        strategy: key,
        strategyLabel: label,
        score: sc,
        maskBytes: new Uint8Array(maskMat.data)
      };
    } else if (!best.maskBytes) {
      best.maskBytes = new Uint8Array(maskMat.data);
    }
  };

  try {
    src = cv.matFromArray(h, w, cv.CV_8UC4, rgba);
    gray = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    blurred = new cv.Mat();
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);

    var runThreshold = function (preferred) {
      var bin = new cv.Mat(), cleaned = null;
      try {
        cv.threshold(blurred, bin, threshold, 255, bgMode === 'light' ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY);
        clearThinEdgeRim(bin, rimThickness);
        cleaned = applyMorphCleanup(cv, bin, 3, baseClose, 0);
        consider('Threshold (' + threshold + ')', 'threshold', cleaned, preferred);
      } finally {
        bin.delete();
        if (cleaned) cleaned.delete();
      }
    };

    var runAutoBg = function () {
      var bg = estimateBackgroundColor(rgba, w, h);
      var dist = null, cleaned = null;
      try {
        dist = buildBgDistanceMask(cv, rgba, w, h, bg, 18);
        clearThinEdgeRim(dist, rimThickness);
        cleaned = applyMorphCleanup(cv, dist, 3, wideClose, 0);
        consider('Auto background (RGB ' + bg.gray + ')', 'auto-bg', cleaned, false);
      } finally {
        if (dist) dist.delete();
        if (cleaned) cleaned.delete();
      }
    };

    var runAdaptive = function () {
      var adap = new cv.Mat(), cleaned = null;
      try {
        var block = Math.max(21, Math.min(51, Math.round(Math.max(w, h) / 28)));
        if (block % 2 === 0) block += 1;
        cv.adaptiveThreshold(blurred, adap, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, bgMode === 'light' ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY, block, 8);
        clearThinEdgeRim(adap, rimThickness);
        cleaned = applyMorphCleanup(cv, adap, 3, baseClose + 4, 0);
        consider('Adaptive lighting', 'adaptive', cleaned, false);
      } finally {
        adap.delete();
        if (cleaned) cleaned.delete();
      }
    };

    var runEdges = function () {
      var edges = new cv.Mat(), closed = null, filled = null;
      try {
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

    if (method === 'threshold') runThreshold(true);
    else if (method === 'adaptive') runAdaptive();
    else if (method === 'edges') runEdges();
    else {
      runThreshold(true);
      var strong = best.cards.length >= 1 && best.cards.length <= 12 &&
        best.cards.every(function (c) { return c.fillRatio >= 0.84 && c.areaRatio <= 0.8; });
      if (!strong) {
        runAutoBg();
        var bgStrong = best.cards.length >= 1 && best.cards.length <= 12 &&
          best.cards.every(function (c) { return c.fillRatio >= 0.82 && c.areaRatio <= 0.82; });
        if (!bgStrong) {
          runAdaptive();
          runEdges();
        }
      }
    }
  } finally {
    if (src) src.delete();
    if (gray) gray.delete();
    if (blurred) blurred.delete();
  }

  return {
    cards: best.cards,
    strategy: best.strategy,
    strategyLabel: best.strategyLabel,
    maskWidth: w,
    maskHeight: h,
    maskBuffer: best.maskBytes ? best.maskBytes.buffer : null
  };
}

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.type === 'init') {
    initWorkerOpenCV().then(function () {
      self.postMessage({ type: 'ready' });
    }).catch(function (err) {
      self.postMessage({ type: 'init-error', error: String(err.message || err) });
    });
    return;
  }

  if (msg.type === 'detect') {
    initWorkerOpenCV().then(function () {
      var res = runDetect(msg);
      var transfer = res.maskBuffer ? [res.maskBuffer] : [];
      self.postMessage({
        type: 'detect-result',
        reqId: msg.reqId,
        result: res
      }, transfer);
    }).catch(function (err) {
      self.postMessage({
        type: 'detect-error',
        reqId: msg.reqId,
        error: String(err.message || err)
      });
    });
  }
};
