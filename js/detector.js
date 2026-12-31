(function (global) {
  'use strict';

  var cvInstance = null;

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

  global.CardSheetDetector = {
    waitForOpenCV: waitForOpenCV,
    isReady: function () { return Boolean(cvInstance && typeof cvInstance.Mat === 'function'); },
    rotateCanvas: rotateCanvas
  };
})(window);
