(function (global) {
  'use strict';

  /**
   * Synthetic off-center studio portrait sample for testing Portrait / Manual / Pixel / Shape modes.
   */
  function createSamplePortrait() {
    var width = 1200;
    var height = 900;
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');

    var grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#eef1ee');
    grad.addColorStop(1, '#dde3de');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    var cx = 690;
    var cy = 380;

    ctx.fillStyle = '#2e4a3d';
    ctx.beginPath();
    ctx.ellipse(cx, 790, 220, 210, 0, Math.PI, Math.PI * 2);
    ctx.fillRect(cx - 220, 790, 440, 120);
    ctx.fill();

    ctx.fillStyle = '#f4f3ef';
    ctx.beginPath();
    ctx.moveTo(cx - 48, 590);
    ctx.lineTo(cx, 665);
    ctx.lineTo(cx + 48, 590);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#d8b498';
    ctx.fillRect(cx - 38, 505, 76, 100);

    ctx.fillStyle = '#e2bfa3';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 118, 152, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#2a2e2c';
    ctx.beginPath();
    ctx.ellipse(cx, cy - 58, 126, 108, 0, Math.PI * 0.96, Math.PI * 2.04);
    ctx.fill();

    ctx.fillStyle = '#2a2e2c';
    ctx.beginPath();
    ctx.ellipse(cx - 42, cy - 12, 10, 7, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 42, cy - 12, 10, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#3b3732';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx - 60, cy - 32);
    ctx.quadraticCurveTo(cx - 42, cy - 40, cx - 22, cy - 32);
    ctx.moveTo(cx + 22, cy - 32);
    ctx.quadraticCurveTo(cx + 42, cy - 40, cx + 60, cy - 32);
    ctx.stroke();

    ctx.strokeStyle = '#b98f72';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 8);
    ctx.lineTo(cx - 6, cy + 32);
    ctx.lineTo(cx + 8, cy + 35);
    ctx.stroke();

    ctx.strokeStyle = '#9c6659';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy + 56, 26, Math.PI * 0.12, Math.PI * 0.88);
    ctx.stroke();

    ctx.fillStyle = 'rgba(46, 74, 61, 0.45)';
    ctx.font = '500 16px ui-monospace, monospace';
    ctx.fillText('SAMPLE PORTRAIT SPECIMEN', 34, 48);

    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) {
        var previewCanvas = global.CardSheetLoader.makeScaledCanvas(canvas, 900);
        global.CardSheetLoader.releaseCanvas(canvas);
        global.CardSheetLoader.createThumbObjectUrl(previewCanvas, 180, false).then(function (thumbUrl) {
          resolve({
            filename: 'sample_portrait.png',
            baseName: 'sample_portrait',
            originalExt: 'png',
            sourceBlob: blob,
            previewCanvas: previewCanvas,
            width: width,
            height: height,
            thumbUrl: thumbUrl
          });
        });
      }, 'image/png');
    });
  }

  global.CardSheetSample = {
    createSamplePortrait: createSamplePortrait
  };
})(window);
