(function (global) {
  'use strict';

  /**
   * Local client-side AI Face Detector.
   * - Over http:// or https://: loads vendored MediaPipe BlazeFace Short Range (6 facial keypoints, 100% local).
   * - Over file:// (or if MediaPipe WASM/module is unavailable): falls back seamlessly to OpenCV.js Haar Cascade
   *   embedded locally in vendor/haarcascade_frontalface_default.js (zero fetch calls).
   */

  var engine = null;          // 'mediapipe' | 'opencv-haar' | null
  var mpDetector = null;
  var cvCascade = null;
  var initPromise = null;
  var lastError = null;

  function canUseMediaPipe() {
    var proto = global.location && global.location.protocol;
    return proto === 'http:' || proto === 'https:';
  }

  async function initMediaPipe() {
    // OpenCV.js leaves its mutated Emscripten `Module` (with a self-returning `.then`) on `window.Module`.
    // MediaPipe's loader reuses `self.Module` if defined, triggering an infinite microtask loop on `await ModuleFactory(...)`.
    if (global.Module) {
      global.Module = undefined;
      try { delete global.Module; } catch (_e) { /* ignore */ }
    }

    var mod = await import('../vendor/mediapipe/vision_bundle.mjs');
    var FilesetResolver = mod.FilesetResolver;
    var FaceDetector = mod.FaceDetector;

    var wasmBase = new URL('vendor/mediapipe/wasm', global.location.href).href;
    var modelPath = new URL('vendor/mediapipe/blaze_face_short_range.tflite', global.location.href).href;

    var vision = await FilesetResolver.forVisionTasks(wasmBase);
    var detector = await FaceDetector.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: modelPath,
        delegate: 'CPU'
      },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.45
    });
    return detector;
  }

  function initOpenCVHaar() {
    var cv = global.cv;
    if (!cv || typeof cv.CascadeClassifier !== 'function') {
      throw new Error('OpenCV CascadeClassifier is unavailable.');
    }
    var xml = global.__OPENCV_HAAR_FACE_XML;
    if (!xml || typeof xml !== 'string') {
      throw new Error('Local Haar cascade XML is unavailable.');
    }

    var fsName = 'haarcascade_frontalface_default.xml';
    try {
      var encoded = new TextEncoder().encode(xml);
      try { cv.FS_unlink('/' + fsName); } catch (_e) { /* not present */ }
      cv.FS_createDataFile('/', fsName, encoded, true, false, false);
    } catch (err) {
      // May already exist if re-initialized
      if (!/exist/i.test(String(err))) throw err;
    }

    var classifier = new cv.CascadeClassifier();
    var ok = classifier.load(fsName);
    if (!ok || classifier.empty()) {
      classifier.delete();
      throw new Error('Failed to load Haar face cascade into OpenCV.');
    }
    return classifier;
  }

  function init() {
    if (initPromise) return initPromise;

    initPromise = (async function () {
      lastError = null;

      // Try MediaPipe BlazeFace first when served over HTTP(S)
      if (canUseMediaPipe()) {
        try {
          mpDetector = await initMediaPipe();
          engine = 'mediapipe';
          return { engine: engine, label: 'BlazeFace AI ready' };
        } catch (err) {
          lastError = err;
          // Fall through cleanly to local OpenCV Haar fallback
        }
      }

      // Fallback: OpenCV.js Haar Cascade (works 100% offline even on file://)
      try {
        if (global.CardSheetDetector) {
          await global.CardSheetDetector.waitForOpenCV();
        }
        cvCascade = initOpenCVHaar();
        engine = 'opencv-haar';
        return { engine: engine, label: 'OpenCV Face ready' };
      } catch (err2) {
        lastError = err2;
        engine = null;
        throw err2;
      }
    })();

    return initPromise;
  }

  function getNaturalSize(el) {
    return {
      w: el.naturalWidth || el.videoWidth || el.width || 1,
      h: el.naturalHeight || el.videoHeight || el.height || 1
    };
  }

  function detectWithMediaPipe(canvas, origWidth, origHeight) {
    var srcSize = getNaturalSize(canvas);
    var fullW = Number(origWidth) || srcSize.w;
    var fullH = Number(origHeight) || srcSize.h;

    // Downscale giant photos for fast, accurate short-range BlazeFace inference
    var maxDim = 1024;
    var proxyScale = Math.min(1, maxDim / Math.max(srcSize.w, srcSize.h));
    var work = canvas;
    var createdWork = false;
    if (proxyScale < 1) {
      work = document.createElement('canvas');
      work.width = Math.max(1, Math.round(srcSize.w * proxyScale));
      work.height = Math.max(1, Math.round(srcSize.h * proxyScale));
      work.getContext('2d').drawImage(canvas, 0, 0, work.width, work.height);
      createdWork = true;
    }

    // Explicit axis-independent scale factors from proxy -> original full-resolution pixels
    var scaleX = fullW / work.width;
    var scaleY = fullH / work.height;

    var res;
    try {
      res = mpDetector.detect(work);
    } finally {
      if (createdWork) {
        work.width = 0;
        work.height = 0;
      }
    }

    var dets = (res && res.detections) ? res.detections : [];
    return dets.map(function (d) {
      var bb = d.boundingBox;
      var score = (d.categories && d.categories[0]) ? d.categories[0].score : 0;

      // MediaPipe boundingBox is in proxy pixel coordinates -> scale explicitly by scaleX / scaleY
      var bx = bb.originX * scaleX;
      var by = bb.originY * scaleY;
      var bw = bb.width * scaleX;
      var bh = bb.height * scaleY;

      // MediaPipe keypoints are normalized [0..1] on the proxy (guard if pixel coords ever appear)
      var keypoints = (d.keypoints || []).map(function (kp) {
        var isNorm = kp.x >= -0.25 && kp.x <= 1.25 && kp.y >= -0.25 && kp.y <= 1.25;
        return {
          x: isNorm ? kp.x * fullW : kp.x * scaleX,
          y: isNorm ? kp.y * fullH : kp.y * scaleY,
          label: kp.label || ''
        };
      });

      return {
        topLeft: { x: bx, y: by },
        bottomRight: { x: bx + bw, y: by + bh },
        box: { x: bx, y: by, w: bw, h: bh },
        score: score,
        keypoints: keypoints,
        landmarks: keypoints,
        engine: 'mediapipe'
      };
    }).sort(function (a, b) {
      return (b.box.w * b.box.h * (0.5 + b.score)) - (a.box.w * a.box.h * (0.5 + a.score));
    });
  }

  function detectWithHaar(canvas, origWidth, origHeight) {
    var cv = global.cv;
    var srcSize = getNaturalSize(canvas);
    var fullW = Number(origWidth) || srcSize.w;
    var fullH = Number(origHeight) || srcSize.h;

    var maxDim = 560;
    var proxyScale = Math.min(1, maxDim / Math.max(srcSize.w, srcSize.h));
    var work = document.createElement('canvas');
    work.width = Math.max(1, Math.round(srcSize.w * proxyScale));
    work.height = Math.max(1, Math.round(srcSize.h * proxyScale));
    work.getContext('2d').drawImage(canvas, 0, 0, work.width, work.height);

    var scaleX = fullW / work.width;
    var scaleY = fullH / work.height;

    var src = null;
    var gray = null;
    var faces = null;
    var out = [];
    try {
      src = cv.imread(work);
      gray = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.equalizeHist(gray, gray);

      faces = new cv.RectVector();
      var minSize = Math.max(32, Math.round(Math.min(work.width, work.height) * 0.08));
      cvCascade.detectMultiScale(gray, faces, 1.18, 4, 0, new cv.Size(minSize, minSize));

      for (var i = 0; i < faces.size(); i++) {
        var r = faces.get(i);
        var fx = r.x * scaleX;
        var fy = r.y * scaleY;
        var fw = r.width * scaleX;
        var fh = r.height * scaleY;
        out.push({
          topLeft: { x: fx, y: fy },
          bottomRight: { x: fx + fw, y: fy + fh },
          box: { x: fx, y: fy, w: fw, h: fh },
          score: 0.75,
          keypoints: [],
          landmarks: [],
          engine: 'opencv-haar'
        });
      }
    } finally {
      if (src) src.delete();
      if (gray) gray.delete();
      if (faces) faces.delete();
      work.width = 0;
      work.height = 0;
    }

    return out.sort(function (a, b) {
      return (b.box.w * b.box.h) - (a.box.w * a.box.h);
    });
  }

  /**
   * Detect faces on `canvas` (which may be a downscaled proxy) and return ALL bounding boxes
   * and landmarks explicitly mapped to `origWidth x origHeight` full-resolution pixels.
   */
  async function detectFaces(canvas, origWidth, origHeight) {
    if (!engine) {
      await init();
    }
    var srcSize = getNaturalSize(canvas);
    var fullW = Number(origWidth) || srcSize.w;
    var fullH = Number(origHeight) || srcSize.h;
    if (engine === 'mediapipe' && mpDetector) {
      return detectWithMediaPipe(canvas, fullW, fullH);
    }
    if (engine === 'opencv-haar' && cvCascade) {
      return detectWithHaar(canvas, fullW, fullH);
    }
    return [];
  }

  global.CardSheetFaceAI = {
    init: init,
    detectFaces: detectFaces,
    getStatus: function () {
      return {
        ready: Boolean(engine),
        engine: engine,
        label: engine === 'mediapipe'
          ? 'BlazeFace AI ready'
          : (engine === 'opencv-haar' ? 'OpenCV Face ready' : 'Unavailable'),
        error: lastError ? String(lastError.message || lastError) : null
      };
    }
  };
})(window);
