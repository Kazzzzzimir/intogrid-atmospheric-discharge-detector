/*
 * Stran za WebView: zajem kamere z getUserMedia (Expo Go nima dostopa do sličic kamere),
 * na vsako sličico izračuna povprečno svetlost mreže 8×6 in jo pošlje aplikaciji.
 * Sporočila (JSON): {type:'ready'} | {type:'error', message} | {type:'size', w, h}
 *   | {type:'frame', t (ms epohe), c: number[48]}
 *   | {type:'lens', lens: 'ultra'|'main', label, exp: 'set'|'none'}
 * Video je raztegnjen na celo okno (object-fit: fill); aplikacija okno nastavi na razmerje slike,
 * zato se mreža 8×6 na zaslonu ujema s polji, iz katerih se računa svetlost.
 * Na spletu teče v <iframe> in pošilja s parent.postMessage.
 *
 * Širokokotno: po dovoljenju poišče zadnjo kamero z imenom »Ultra Wide« (iOS jo tako imenuje)
 * ali pa nastavi najmanjšo povečavo (zoom < 1, nekateri Androidi). Če je ni, ostane glavna kamera.
 * Zatemnitev: kjer brskalnik dovoli (Android Chrome), zmanjša osvetlitev (exposureCompensation);
 * iOS tega ne dovoli – tam ostane programska zatemnitev v detektorju (odštevanje ozadja, izločanje
 * prenasičenih polj).
 */
export const GRID_W = 8;
export const GRID_H = 6;

export function cameraHtml(opts: { wide: boolean; dark: boolean }) {
  return `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}
video{width:100%;height:100%;object-fit:fill;display:block}
#m{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#8a929c;font:12px system-ui;text-align:center;padding:4px}</style>
</head><body><video id="v" playsinline muted autoplay></video><div id="m">kamera …</div>
<script>
(function () {
  var GW = ${GRID_W}, GH = ${GRID_H}, SW = 32, SH = 24, WIDE = ${opts.wide ? 'true' : 'false'}, DARK = ${opts.dark ? 'true' : 'false'};
  function send(o) {
    var s = JSON.stringify(o);
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(s);
    else if (window.parent !== window) window.parent.postMessage(s, '*');
  }
  var v = document.getElementById('v'), msg = document.getElementById('m');
  var cv = document.createElement('canvas'); cv.width = SW; cv.height = SH;
  var cx = cv.getContext('2d', { willReadFrequently: true });
  var origin = performance.timeOrigin || (Date.now() - performance.now());
  var per = (SW / GW) * (SH / GH);

  var sentW = 0, sentH = 0;
  function frame(t) {
    if (v.readyState < 2) return;
    if (v.videoWidth && (v.videoWidth !== sentW || v.videoHeight !== sentH)) {
      sentW = v.videoWidth; sentH = v.videoHeight;
      send({ type: 'size', w: sentW, h: sentH });
    }
    cx.drawImage(v, 0, 0, SW, SH);
    var d = cx.getImageData(0, 0, SW, SH).data, c = new Array(GW * GH);
    for (var i = 0; i < c.length; i++) c[i] = 0;
    for (var y = 0; y < SH; y++) for (var x = 0; x < SW; x++) {
      var p = (y * SW + x) * 4;
      c[((y / (SH / GH)) | 0) * GW + ((x / (SW / GW)) | 0)] += (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) / per;
    }
    for (var j = 0; j < c.length; j++) c[j] = Math.round(c[j] * 10) / 10;
    send({ type: 'frame', t: origin + t, c: c });
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    msg.textContent = 'kamera ni na voljo';
    send({ type: 'error', message: 'getUserMedia ni na voljo' });
    return;
  }
  var base = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } };
  function open(extra) {
    var c = {}; for (var k in base) c[k] = base[k]; for (var k2 in extra) c[k2] = extra[k2];
    return navigator.mediaDevices.getUserMedia({ video: c, audio: false });
  }
  function stopAll(s) { try { s.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }

  // 1) zadnja kamera (dovoljenje, imena kamer), 2) po želji ultra širokokotna
  open({ facingMode: { ideal: 'environment' } }).then(function (s) {
    if (!WIDE || !navigator.mediaDevices.enumerateDevices) return { s: s, lens: 'main' };
    return navigator.mediaDevices.enumerateDevices().then(function (list) {
      var uw = null;
      list.forEach(function (d) { if (d.kind === 'videoinput' && /ultra.?wide|ultra.?širok/i.test(d.label || '')) uw = d; });
      if (!uw) return { s: s, lens: 'main' };
      var cur = s.getVideoTracks()[0];
      if (cur && cur.getSettings && cur.getSettings().deviceId === uw.deviceId) return { s: s, lens: 'ultra' };
      stopAll(s);
      return open({ deviceId: { exact: uw.deviceId } }).then(function (s2) { return { s: s2, lens: 'ultra' }; },
        function () { return open({ facingMode: { ideal: 'environment' } }).then(function (s3) { return { s: s3, lens: 'main' }; }); });
    }, function () { return { s: s, lens: 'main' }; });
  }).then(function (r) {
    var s = r.s, track = s.getVideoTracks()[0], lens = r.lens, exp = 'none', adv = [];
    try {
      var caps = track.getCapabilities ? track.getCapabilities() : {};
      // širokokotno z najmanjšo povečavo (nekateri Androidi imajo zoom 0,5–0,6)
      if (WIDE && lens !== 'ultra' && caps.zoom && caps.zoom.min < 1) { adv.push({ zoom: caps.zoom.min }); lens = 'ultra'; }
      if (DARK && caps.exposureCompensation && caps.exposureCompensation.min < 0) {
        adv.push({ exposureCompensation: Math.max(caps.exposureCompensation.min, -2) });
        exp = 'set';
      }
      if (adv.length) track.applyConstraints({ advanced: adv }).catch(function () {});
    } catch (e) {}
    v.srcObject = s;
    var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
    msg.style.display = 'none';
    send({ type: 'lens', lens: lens, label: track && track.label || '', exp: exp });
    send({ type: 'ready' });
    if (v.requestVideoFrameCallback) {
      var onVF = function (now, meta) {
        var ct = meta && meta.captureTime;
        frame(ct && Math.abs(ct - now) < 1000 ? ct : now);
        v.requestVideoFrameCallback(onVF);
      };
      v.requestVideoFrameCallback(onVF);
    } else {
      var loop = function () { frame(performance.now()); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    }
  }).catch(function (e) {
    msg.textContent = 'kamera: ' + (e && e.name || 'napaka');
    send({ type: 'error', message: String(e && (e.name + ': ' + e.message) || e) });
  });
})();
</script></body></html>`;
}
