(function (global) {
  'use strict';

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function drawSampleCard(ctx, cfg) {
    ctx.save();
    ctx.translate(cfg.cx, cfg.cy);
    ctx.rotate((cfg.angleDeg * Math.PI) / 180);

    var w = cfg.w;
    var h = cfg.h;
    var x = -w / 2;
    var y = -h / 2;

    ctx.save();
    ctx.shadowColor = 'rgba(20, 24, 22, 0.1)';
    ctx.shadowBlur = 5;
    ctx.shadowOffsetX = 1;
    ctx.shadowOffsetY = 2;
    roundRectPath(ctx, x, y, w, h, 24);
    ctx.fillStyle = cfg.baseColor;
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRectPath(ctx, x, y, w, h, 24);
    ctx.clip();

    ctx.fillStyle = cfg.bandColor;
    ctx.fillRect(x, y, w, cfg.portrait ? 78 : 66);

    ctx.fillStyle = '#ffffff';
    ctx.font = '600 20px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(cfg.issuer, x + 28, y + (cfg.portrait ? 48 : 41));

    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = '500 13px ui-monospace, monospace';
    ctx.fillText('SAMPLE', x + w - 82, y + (cfg.portrait ? 46 : 39));

    if (cfg.portrait) {
      roundRectPath(ctx, x + 76, y + 110, w - 152, 168, 12);
      ctx.fillStyle = cfg.accentSoft;
      ctx.fill();
      ctx.strokeStyle = cfg.bandColor;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = cfg.bandColor;
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.arc(x + w / 2, y + 174, 34, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + 258, 56, 38, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.fillStyle = '#232825';
      ctx.font = '600 22px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(cfg.name, x + w / 2, y + 324);
      ctx.fillStyle = '#5f6862';
      ctx.font = '500 15px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(cfg.role, x + w / 2, y + 350);
      ctx.fillStyle = '#232825';
      ctx.font = '500 14px ui-monospace, monospace';
      ctx.fillText(cfg.idNum, x + w / 2, y + 392);
      ctx.textAlign = 'left';

      var bx = x + 52;
      var by = y + h - 78;
      ctx.fillStyle = '#2b302d';
      for (var bi = 0; bi < 42; bi++) {
        var bw = (bi * 7 + 3) % 4 === 0 ? 4 : 2;
        if (bi % 5 !== 2) ctx.fillRect(bx + bi * 5.2, by, bw, 36);
      }
    } else {
      roundRectPath(ctx, x + 28, y + 96, 118, 146, 10);
      ctx.fillStyle = cfg.accentSoft;
      ctx.fill();
      ctx.strokeStyle = cfg.bandColor;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.fillStyle = cfg.bandColor;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.arc(x + 87, y + 148, 25, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(x + 87, y + 216, 40, 28, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.fillStyle = '#6c746e';
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText('CARD HOLDER', x + 172, y + 114);
      ctx.fillStyle = '#1f2421';
      ctx.font = '600 24px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(cfg.name, x + 172, y + 142);

      ctx.fillStyle = '#6c746e';
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText('DEPARTMENT', x + 172, y + 178);
      ctx.fillStyle = '#333a36';
      ctx.font = '500 16px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(cfg.role, x + 172, y + 200);

      roundRectPath(ctx, x + 172, y + 220, 44, 30, 5);
      ctx.fillStyle = '#d4c39b';
      ctx.fill();
      ctx.strokeStyle = '#a89467';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#2e3430';
      ctx.font = '600 16px ui-monospace, monospace';
      ctx.fillText(cfg.idNum, x + 232, y + 241);

      ctx.fillStyle = 'rgba(0,0,0,0.06)';
      ctx.fillRect(x, y + h - 42, w, 42);
      ctx.fillStyle = '#535b55';
      ctx.font = '500 12px ui-monospace, monospace';
      ctx.fillText('VALID THRU ' + cfg.valid + '  ·  DEMO SPECIMEN', x + 28, y + h - 17);
    }

    ctx.restore();

    roundRectPath(ctx, x, y, w, h, 24);
    ctx.strokeStyle = 'rgba(31, 36, 33, 0.22)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();
  }

  function createSampleScanSheet() {
    var width = 1600;
    var height = 1920;
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');

    ctx.fillStyle = '#f6f5f2';
    ctx.fillRect(0, 0, width, height);

    for (var i = 0; i < 65; i++) {
      var dx = ((i * 397) % width);
      var dy = ((i * 613) % height);
      var r = 0.6 + (i % 3) * 0.4;
      ctx.fillStyle = 'rgba(130, 128, 120, ' + (0.14 + (i % 4) * 0.05) + ')';
      ctx.beginPath();
      ctx.arc(dx, dy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    drawSampleCard(ctx, {
      cx: 455, cy: 400, w: 580, h: 365, angleDeg: -6.5,
      baseColor: '#e7ece8', bandColor: '#2e4a3d', accentSoft: '#d7e2db',
      issuer: 'CITY LIBRARY PASS', name: 'A. Sharma', role: 'Archival Member',
      idNum: 'LIB-2048-910', valid: '12/2028'
    });

    drawSampleCard(ctx, {
      cx: 1150, cy: 430, w: 580, h: 365, angleDeg: 4.2,
      baseColor: '#ece9e1', bandColor: '#5c4b37', accentSoft: '#dfd8cb',
      issuer: 'METRO TRANSIT', name: 'R. Nair', role: 'Annual Commuter',
      idNum: 'MTR-7712-034', valid: '08/2027'
    });

    drawSampleCard(ctx, {
      cx: 455, cy: 1180, w: 365, h: 580, angleDeg: -3.5, portrait: true,
      baseColor: '#e6eaee', bandColor: '#364d63', accentSoft: '#d4dee7',
      issuer: 'STUDIO PASS', name: 'M. Verma', role: 'Workshop Fellow',
      idNum: 'ST-4491-2026', valid: '06/2029'
    });

    drawSampleCard(ctx, {
      cx: 1110, cy: 1210, w: 580, h: 365, angleDeg: 7.5,
      baseColor: '#efe8e4', bandColor: '#6d3f39', accentSoft: '#e4d5cf',
      issuer: 'DESIGN SUMMIT', name: 'K. Patel', role: 'Speaker Credential',
      idNum: 'DSM-0194-26', valid: '11/2026'
    });

    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) {
        var previewCanvas = global.CardSheetLoader.makeScaledCanvas(canvas, 900);
        global.CardSheetLoader.releaseCanvas(canvas);
        global.CardSheetLoader.createThumbObjectUrl(previewCanvas, 180, false).then(function (thumbUrl) {
          resolve({
            filename: 'sample_id_sheet.png',
            baseName: 'sample_id_sheet',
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

    // Soft studio paper gradient
    var grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#eef1ee');
    grad.addColorStop(1, '#dde3de');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle off-center subject
    var cx = 690;
    var cy = 380;

    // Shoulders
    ctx.fillStyle = '#2e4a3d';
    ctx.beginPath();
    ctx.ellipse(cx, 790, 220, 210, 0, Math.PI, Math.PI * 2);
    ctx.fillRect(cx - 220, 790, 440, 120);
    ctx.fill();

    // Collar
    ctx.fillStyle = '#f4f3ef';
    ctx.beginPath();
    ctx.moveTo(cx - 48, 590);
    ctx.lineTo(cx, 665);
    ctx.lineTo(cx + 48, 590);
    ctx.closePath();
    ctx.fill();

    // Neck
    ctx.fillStyle = '#d8b498';
    ctx.fillRect(cx - 38, 505, 76, 100);

    // Head
    ctx.fillStyle = '#e2bfa3';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 118, 152, 0, 0, Math.PI * 2);
    ctx.fill();

    // Hair
    ctx.fillStyle = '#2a2e2c';
    ctx.beginPath();
    ctx.ellipse(cx, cy - 58, 126, 108, 0, Math.PI * 0.96, Math.PI * 2.04);
    ctx.fill();

    // Simple subtle eyes, brows, nose, mouth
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

    // Small tasteful label in corner (outside typical crop frame)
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
    createSampleScanSheet: createSampleScanSheet,
    createSamplePortrait: createSamplePortrait
  };
})(window);
