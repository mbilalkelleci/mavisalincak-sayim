// Kamerayla barkod okuma.
//  - Ekranda görünen kamera görüntüsü neyse o taranır (görünmeyen kenarlar atılır; küçük etiketler daha iyi okunur).
//  - Telefonun kendi okuyucusu varsa (Android Chrome) o kullanılır; yoksa ya da 3 saniyede bir şey okuyamazsa
//    ZXing kitaplığı da devreye girer (iPhone'da hep ZXing).
//  - Destekleyen telefonlarda sürekli netleme açılır; yakınlaştırma ve ışık (flaş) düğmeleri için bilgi döner.
export const ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/+esm';
const ZXING = ZXING_URL;
const FORMATS = ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'itf', 'codabar', 'qr_code'];
const HINT_POSSIBLE_FORMATS = 2, HINT_TRY_HARDER = 3;   // ZXing DecodeHintType değerleri
const MAX_WIDTH = 1600;

async function loadZxing() {
  const z = await import(ZXING);
  const f = z.BarcodeFormat;
  const hints = new Map([
    [HINT_TRY_HARDER, true],
    [HINT_POSSIBLE_FORMATS, [f.EAN_13, f.EAN_8, f.CODE_128, f.CODE_39, f.UPC_A, f.UPC_E, f.ITF, f.CODABAR, f.QR_CODE]]
  ]);
  return new z.BrowserMultiFormatReader(hints);
}

/**
 * Kamerayı açar; okunan her barkod için onCode(metin) çağrılır.
 * Döner: { stop(), zoom: null | { min, max, set(deger) }, torch: null | (acik) => Promise }
 */
export async function startScanner(video, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Bu tarayıcı kameraya izin vermiyor.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  const track = stream.getVideoTracks()[0];
  let caps = {};
  try { caps = track.getCapabilities?.() ?? {}; } catch { }
  if (caps.focusMode?.includes?.('continuous')) { try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { } }

  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  await video.play();

  let stopped = false, zxing = null, zxingLoading = false, lastNativeHit = 0;
  const started = Date.now();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  let detector = null;
  if ('BarcodeDetector' in window) {
    try { const ok = await window.BarcodeDetector.getSupportedFormats(); const f = FORMATS.filter(x => ok.includes(x)); if (f.length) detector = new window.BarcodeDetector({ formats: f }); } catch { }
  }
  const needZxing = () => { if (!zxing && !zxingLoading) { zxingLoading = true; loadZxing().then(r => zxing = r).catch(() => { zxingLoading = false; }); } };
  if (!detector) needZxing();

  /** Ekranda görünen bölümü (object-fit: cover ile kırpılmış hali) tuvale çizer. */
  const grab = () => {
    const vw = video.videoWidth, vh = video.videoHeight, cw = video.clientWidth || vw, ch = video.clientHeight || vh;
    if (!vw || !vh) return false;
    const scale = Math.max(cw / vw, ch / vh);
    const w = Math.min(vw, cw / scale), h = Math.min(vh, ch / scale);
    const k = Math.min(1, MAX_WIDTH / w);
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    ctx.drawImage(video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
    return true;
  };

  const tick = async () => {
    if (stopped) return;
    try {
      if (grab()) {
        if (detector) {
          const found = await detector.detect(canvas);
          for (const c of found) if (c.rawValue) { lastNativeHit = Date.now(); onCode(c.rawValue); }
          // Telefonun okuyucusu sessiz kalıyorsa (bazı telefonlarda modül inmemiş olur) ZXing'i de çalıştır
          if (!lastNativeHit && Date.now() - started > 3000) needZxing();
        }
        if (zxing && !stopped && Date.now() - lastNativeHit > 1500) {
          try { const r = zxing.decodeFromCanvas(canvas); if (r?.getText()) onCode(r.getText()); } catch { /* bu karede barkod yok */ }
        }
      }
    } catch { /* kare hazır değil */ }
    setTimeout(tick, 90);
  };
  tick();

  const zoom = caps.zoom && caps.zoom.max > caps.zoom.min
    ? { min: caps.zoom.min, max: caps.zoom.max, set: v => track.applyConstraints({ advanced: [{ zoom: Math.min(caps.zoom.max, Math.max(caps.zoom.min, v)) }] }).catch(() => { }) }
    : null;
  const torch = caps.torch ? on => track.applyConstraints({ advanced: [{ torch: !!on }] }).catch(() => { }) : null;

  return {
    zoom, torch,
    stop() { stopped = true; stream.getTracks().forEach(t => t.stop()); video.srcObject = null; }
  };
}
