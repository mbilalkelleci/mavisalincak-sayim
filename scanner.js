// Kamerayla barkod okuma. Telefonun kendi okuyucusu varsa (Android Chrome) onu, yoksa (iPhone) ZXing kitaplığını kullanır.
const ZXING = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/+esm';
const FORMATS = ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'itf', 'codabar', 'qr_code'];

/** Kamerayı açar; okunan her barkod için onCode(metin) çağrılır. Kapatmak için dönen işlevi çağırın. */
export async function startScanner(video, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Bu tarayıcı kameraya izin vermiyor.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  await video.play();
  let stopped = false, controls = null;

  let detector = null;
  if ('BarcodeDetector' in window) {
    try { const ok = await window.BarcodeDetector.getSupportedFormats(); const f = FORMATS.filter(x => ok.includes(x)); if (f.length) detector = new window.BarcodeDetector({ formats: f }); } catch { /* kitaplığa düş */ }
  }
  if (detector) {
    const tick = async () => {
      if (stopped) return;
      try { for (const c of await detector.detect(video)) if (c.rawValue) onCode(c.rawValue); } catch { /* kare hazır değil */ }
      setTimeout(tick, 120);
    };
    tick();
  } else {
    const { BrowserMultiFormatReader } = await import(ZXING);
    controls = await new BrowserMultiFormatReader().decodeFromVideoElement(video, result => { if (result && !stopped) onCode(result.getText()); });
  }
  return () => { stopped = true; try { controls?.stop(); } catch { } stream.getTracks().forEach(t => t.stop()); video.srcObject = null; };
}
