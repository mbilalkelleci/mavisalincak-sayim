import { createStore } from './store.js';
import { startScanner, ZXING_URL } from './scanner.js';

const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n).toLocaleString('tr-TR', { maximumFractionDigits: 2 });
const fold = s => String(s).toLocaleLowerCase('tr-TR');
const MAX_QTY = 100000;

let store, me = { uid: null, device: null };
let catalog = null;            // { items: Map(barkod → { name, stock }), updatedAt }
let counts = [];               // açık sayımlar
let current = null;            // içinde bulunulan liste { id, title, kind: 'stock' (stok sayımı) | 'stall' (tezgah) }
let entries = [];              // o sayımdaki bütün telefonların kayıtları
let totals = new Map();        // barkod → { total, mine (yoksa null), by: Map(telefon adı → adet) }
let selected = null;           // ekrandaki kartın barkodu
let tab = 'counted';
let stopCounts = null, stopEntries = null, scanner = null, wakeLock = null, audio = null;
let zoomLevel = 1, torchOn = false;
let lastScan = { code: '', at: 0 };
let unsentEntries = 0;         // internete gönderilmeyi bekleyen sayım kaydı
// Tezgah: izlenen tezgah listesi { id, title, taken: Map(barkod → götürülen), sold: Map(barkod → satılan) } — bütün telefonların toplamı
let stall = null, stopStall = null;
// Satış ekranı
let inSale = false, cart = [], pay = { method: 'Nakit', bank: '' }, mySales = [], stopSales = null;

// ---------- küçük yardımcılar ----------
/** İnternet yokken üstte bilgi şeridi gösterir. */
function showNet() { $('#net').hidden = navigator.onLine; }
window.addEventListener('online', showNet);
window.addEventListener('offline', showNet);

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 3500);
}
function beep(ok = true) {
  navigator.vibrate?.(ok ? 60 : [80, 60, 80]);
  if (!audio) return;
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = ok ? 1100 : 300; g.gain.value = 0.15;
  o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.09 : 0.25));
}
const product = barcode => catalog.items.get(barcode);
const cleanBarcode = s => String(s).trim().replace(/\s+/g, '');
const validBarcode = b => b.length > 0 && b.length <= 64 && !/[\/\t\n]/.test(b);

// ---------- tezgah ----------
const isStall = () => current?.kind === 'stall';
/** Satışların düşeceği tezgah listesi: açık olanların en yenisi. */
const activeStall = () => counts.find(c => c.kind === 'stall') ?? null;
const sumByBarcode = list => { const m = new Map(); for (const x of list) m.set(x.barcode, (m.get(x.barcode) ?? 0) + (Number(x.qty) || 0)); return m; };
/** Tezgah ekranında kalan adet (götürülen, ekrandaki en güncel sayıdan alınır). */
const remaining = b => (totals.get(b)?.total ?? 0) - (stall?.sold.get(b) ?? 0);
/** Satış ekranında tezgahta kalan adet. */
const stallLeft = b => (stall.taken.get(b) ?? 0) - (stall.sold.get(b) ?? 0);

function watchStall(c) {
  if (stall?.id === c.id) return;
  unwatchStall();
  const s = stall = { id: c.id, title: c.title, taken: new Map(), sold: new Map() };
  const changed = () => {
    if (stall !== s) return;
    if (inSale) { refreshSale(); if ($('#q')?.value) search($('#q').value); } else refresh();
  };
  const stopTaken = store.watchEntries(c.id, list => { s.taken = sumByBarcode(list); changed(); });
  // Reddedilen satış tezgahtan düşmez (ürün tezgahta duruyor demektir)
  const stopSold = store.watchStallSales(c.id, list => { s.sold = sumByBarcode(list.filter(x => x.status !== 'rejected').flatMap(x => x.items)); changed(); });
  stopStall = () => { stopTaken(); stopSold(); };
}
function unwatchStall() { stopStall?.(); stopStall = null; stall = null; }

// ---------- açılış ----------
(async function main() {
  showNet();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => { });
    // Barkod kitaplığı ilk kamera açılışında indirilir; internetsiz yerde de açılabilsin diye önceden telefona al
    const warm = () => { if (navigator.serviceWorker.controller && navigator.onLine) import(ZXING_URL).catch(() => { }); };
    navigator.serviceWorker.ready.then(warm);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      warm();
      // Uygulamanın yeni hali indi: ortada yarım iş yoksa hemen yeni hale geç
      if (hadController && !current && !inSale) location.reload();
    });
  }
  try { store = await createStore(); }
  catch (e) { app.innerHTML = `<section class="box"><h1>Bağlanılamadı</h1><p>İnternet bağlantısını kontrol edip sayfayı yenileyin.</p><p class="muted">${esc(e.message)}</p></section>`; return; }
  if (!store) { app.innerHTML = '<section class="box"><h1>Kurulum tamamlanmadı</h1><p>Ortak kayıt adresi henüz girilmedi (config.js).</p></section>'; return; }
  store.start(async state => {
    const before = me.device?.approved;
    me = state;
    if (state.error) { app.innerHTML = `<section class="box"><h1>Bağlanılamadı</h1><p class="muted">${esc(state.error)}</p></section>`; return; }
    if (!state.uid) return;
    if (!state.device) return renderSetup();
    if (!state.device.approved) return renderWait();
    if (before && catalog) return;          // zaten içerideyiz; ekranı bozma
    await enter();
  });
})();

async function enter() {
  app.innerHTML = '<p class="center muted">Ürün listesi yükleniyor…</p>';
  try {
    catalog = await store.loadCatalog(fresh => {       // internet varsa arkadan gelen yeni liste
      catalog = fresh;
      if (current) refresh(); else if (!inSale) renderCounts();
    });
  }
  catch (e) { app.innerHTML = `<section class="box"><h1>Ürün listesi alınamadı</h1><p class="muted">${esc(e.message)}</p><button data-act="reload" class="primary">Tekrar dene</button></section>`; return; }
  stopCounts?.();
  stopCounts = store.watchCounts(list => {
    counts = list;
    if (inSale) {
      // Satış sırasında tezgah listesi açıldı / kapatıldı: satışlar artık yeni duruma göre düşer
      const s = activeStall();
      if (s?.id !== stall?.id) { if (s) watchStall(s); else unwatchStall(); renderSaleHead(); refreshSale(); }
    } else if (!current) renderCounts();
    else if (!list.some(c => c.id === current.id)) { toast('Bu liste yönetici tarafından kapatıldı.'); leaveCount(); }
  });
}

// ---------- ekranlar ----------
function renderSetup() {
  app.innerHTML = `<section class="box">
    <h1>Mavi Salıncak Sayım</h1>
    <p>Bu telefona bir ad verin. Sayımda kimin neyi saydığı bu adla görünür.</p>
    <input id="name" maxlength="30" placeholder="Örn. Aleyna'nın telefonu" autocomplete="off">
    <button data-act="register" class="primary">Katıl</button>
  </section>`;
}

function renderWait() {
  app.innerHTML = `<section class="box">
    <h1>Onay bekleniyor</h1>
    <p><b>${esc(me.device.name)}</b> adıyla kayıt alındı.</p>
    <p>Yönetici panelinden bu telefon onaylanınca sayım ekranı kendiliğinden açılır. Bu sayfayı kapatmanıza gerek yok.</p>
  </section>`;
}

function renderCounts() {
  const when = catalog.updatedAt ? catalog.updatedAt.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : 'bilinmiyor';
  const open = kind => counts.filter(c => c.kind === kind)
    .map(c => `<button class="big" data-act="open" data-id="${esc(c.id)}">${esc(c.title)}<small>${esc(c.createdAt.toLocaleDateString('tr-TR'))}</small></button>`).join('');
  const st = activeStall();
  app.innerHTML = `<section class="box">
    <h1>Mavi Salıncak</h1>
    <p class="muted">${esc(me.device.name)} • ${num(catalog.items.size)} ürün • liste: ${esc(when)}</p>
    ${catalog.items.size === 0 ? '<p class="warn">Ürün listesi henüz gönderilmemiş. Yönetici panelinden "Ürün listesini gönder" yapılmalı.</p>' : ''}
    <button data-act="sale" class="primary big">Satış yap<small>${st ? `Satılanlar "${esc(st.title)}" tezgahından düşer` : 'Ürünleri okutup satışı kaydedin'}; panelde onaylanınca fişe dönüşür</small></button>
    <hr>
    <h1>Tezgah</h1>
    <p class="muted">Tezgaha götürdüklerinizi okutun. Satışlar bu listeden düşer, tezgahta kalan görünür. Dükkanın stoğunu değiştirmez.</p>
    ${open('stall')}
    <button data-act="create" data-kind="stall">Yeni tezgah listesi başlat</button>
    <hr>
    <h1>Stok sayımı</h1>
    <p class="muted">Dükkandaki stoğun tamamını saymak içindir; panelde onaylanınca stok sayılan adede eşitlenir. Tezgah için kullanmayın.</p>
    ${open('stock')}
    <button data-act="create" data-kind="stock">Yeni stok sayımı başlat</button>
  </section>`;
}

function renderCount() {
  app.innerHTML = `
    <header class="bar"><button data-act="back" aria-label="Geri">‹</button><div><b>${esc(current.title)}</b><small id="stats"></small></div></header>
    <div id="cam" hidden><video id="video" muted playsinline></video><div class="aim"></div>
      <div class="camtools"><button data-act="zoom" id="btnZoom" hidden>Yakınlaştır</button><button data-act="torch" id="btnTorch" hidden>Işık</button></div></div>
    <p id="camHint" class="muted" hidden>Barkodu kırmızı çizgiye getirin, telefonu sabit tutun. Okumazsa telefonu biraz uzaklaştırın (çok yakında kamera netleyemez); varsa "Yakınlaştır"a basın.</p>
    <div class="row"><button data-act="camera" id="btnCam" class="primary">Kamerayla okut</button>${isStall() ? '<button data-act="sale">Satış yap</button>' : ''}</div>
    <div class="row"><input id="q" placeholder="Barkod yazın ya da ürün adı arayın" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>
    <div id="found"></div>
    <div id="card"></div>
    <nav class="tabs">${(isStall() ? ['taken', 'left', 'out'] : ['counted', 'diff', 'missing']).map(t => `<button data-act="tab" data-tab="${t}"></button>`).join('')}</nav>
    <div id="list"></div>`;
  refresh();
}

/** Sayım / tezgah ekranının değişen kısımlarını günceller (kamera görüntüsüne dokunmadan). */
function refresh() {
  if (!current || !$('#list')) return;
  totals = new Map();
  for (const e of entries) {
    let t = totals.get(e.barcode);
    if (!t) totals.set(e.barcode, t = { total: 0, mine: null, by: new Map() });
    t.total += e.qty;
    t.by.set(e.device || 'Adsız telefon', (t.by.get(e.device || 'Adsız telefon') ?? 0) + e.qty);
    if (e.uid === me.uid) t.mine = e.qty;
  }
  const waiting = unsentEntries ? ` • ${num(unsentEntries)} kayıt gönderilmeyi bekliyor` : '';
  let lists, labels;
  if (isStall()) {
    const sold = stall?.sold ?? new Map();
    const all = [...new Set([...totals.keys(), ...sold.keys()])];   // listeye okutulmadan satılanlar da görünsün
    const sum = values => [...values].reduce((a, v) => a + v, 0);
    $('#stats').textContent = `${num(sum([...totals.values()].map(t => t.total)))} adet götürüldü • ${num(sum(sold.values()))} satıldı` + waiting;
    lists = { taken: [...totals.keys()], left: all.filter(b => remaining(b) > 0), out: all.filter(b => remaining(b) <= 0) };
    labels = { taken: 'Götürülen', left: 'Kalan', out: 'Biten' };
  } else {
    const phones = new Set(entries.map(e => e.uid)).size;
    $('#stats').textContent = `${num(totals.size)} ürün sayıldı • ${phones} telefon` + waiting;
    const counted = [...totals.keys()];
    lists = {
      counted, diff: counted.filter(b => totals.get(b).total !== (product(b)?.stock ?? 0)),
      missing: [...catalog.items.keys()].filter(b => !totals.has(b) && product(b).stock !== 0)
    };
    labels = { counted: 'Sayılan', diff: 'Farklı', missing: 'Sayılmayan' };
  }
  for (const b of app.querySelectorAll('.tabs button')) { b.textContent = `${labels[b.dataset.tab]} (${num(lists[b.dataset.tab].length)})`; b.classList.toggle('on', b.dataset.tab === tab); }

  const rows = lists[tab].map(b => ({ b, name: product(b)?.name ?? 'Listede olmayan barkod' }))
    .sort((x, y) => x.name.localeCompare(y.name, 'tr'));
  const LIMIT = 200;
  const empty = tab === 'counted' ? 'Henüz ürün sayılmadı.' : tab === 'taken' ? 'Henüz ürün okutulmadı. Tezgaha götürdüklerinizi okutun.' : 'Bu listede ürün yok.';
  $('#list').innerHTML = (rows.length ? '' : `<p class="center muted">${empty}</p>`)
    + rows.slice(0, LIMIT).map(({ b, name }) => itemRow(b, name)).join('')
    + (rows.length > LIMIT ? `<p class="center muted">İlk ${LIMIT} ürün gösteriliyor (toplam ${num(rows.length)}). Aramak için yukarıdaki kutuyu kullanın.</p>` : '');
  renderCard();
}

function itemRow(barcode, name) {
  const t = totals.get(barcode), stock = product(barcode)?.stock ?? 0;
  if (isStall()) {
    const sold = stall?.sold.get(barcode) ?? 0, rem = remaining(barcode);
    return `<button class="item" data-act="select" data-barcode="${esc(barcode)}">
      <span><b>${esc(name)}</b><small>${esc(barcode)}</small></span>
      <span class="right">${t || sold ? `<b>${num(rem)}</b><small>götürülen ${num(t?.total ?? 0)} • satılan ${num(sold)}</small>` : `<small>dükkanda</small><b>${num(stock)}</b>`}</span>
      ${rem < 0 ? `<span class="badge bad">${num(rem)}</span>` : rem === 0 && t ? '<span class="badge ok">bitti</span>' : ''}
    </button>`;
  }
  const d = t ? t.total - stock : null;
  return `<button class="item" data-act="select" data-barcode="${esc(barcode)}">
    <span><b>${esc(name)}</b><small>${esc(barcode)}</small></span>
    <span class="right">${t ? `<b>${num(t.total)}</b><small>sistemde ${num(stock)}</small>` : `<small>sistemde</small><b>${num(stock)}</b>`}</span>
    ${d === null ? '' : `<span class="badge ${d === 0 ? 'ok' : 'bad'}">${d === 0 ? '✓' : (d > 0 ? '+' : '') + num(d)}</span>`}
  </button>`;
}

function renderCard() {
  const card = $('#card');
  if (!card) return;
  if (!selected) { card.innerHTML = ''; return; }
  const p = product(selected), t = totals.get(selected), stock = p?.stock ?? 0;
  const others = t ? [...t.by].map(([n, q]) => `${esc(n)}: ${num(q)}`).join(' • ') : '';
  const buttons = `<div class="row three">
      <button data-act="minus" ${t?.mine ? '' : 'disabled'}>−1</button>
      <button data-act="plus" class="primary">+1</button>
      <button data-act="setqty">Adet yaz</button>
    </div>`;
  if (isStall()) {
    const sold = stall?.sold.get(selected) ?? 0, rem = remaining(selected);
    card.innerHTML = `<div class="card ${rem < 0 ? 'bad' : ''}">
    <div class="name">${p ? esc(p.name) : 'Listede olmayan barkod'}</div>
    <div class="muted">${esc(selected)}${p ? ' • dükkan stoğu ' + num(stock) : ''}</div>
    ${p ? '' : '<p class="warn">Bu barkod ürün listesinde yok. Yanlış okunmuş olabilir.</p>'}
    <div class="nums">
      <div><small>Götürülen</small><b>${t ? num(t.total) : '–'}</b></div>
      <div><small>Satılan</small><b>${num(sold)}</b></div>
      <div><small>Kalan</small><b>${t || sold ? num(rem) : '–'}</b></div>
    </div>
    ${others ? `<div class="muted">${others}</div>` : ''}
    ${rem < 0 ? '<p class="warn">Götürülenden fazla satılmış görünüyor. Tezgaha götürülen adedi düzeltin.</p>' : ''}
    ${buttons}
    ${t && t.mine !== null ? '<button data-act="remove" class="link">Bu telefonun tezgah listesinden çıkar</button>' : ''}
  </div>`;
    return;
  }
  const d = t ? t.total - stock : null;
  card.innerHTML = `<div class="card ${d === null ? '' : d === 0 ? 'ok' : 'bad'}">
    <div class="name">${p ? esc(p.name) : 'Listede olmayan barkod'}</div>
    <div class="muted">${esc(selected)}</div>
    ${p ? '' : '<p class="warn">Bu barkod ürün listesinde yok. Yanlış okunmuş olabilir; eminseniz +1 ile sayabilirsiniz.</p>'}
    <div class="nums">
      <div><small>Sistemde</small><b>${num(stock)}</b></div>
      <div><small>Sayılan</small><b>${t ? num(t.total) : '–'}</b></div>
      <div><small>Fark</small><b>${d === null ? '–' : (d > 0 ? '+' : '') + num(d)}</b></div>
    </div>
    ${others ? `<div class="muted">${others}</div>` : ''}
    ${t?.mine === 0 ? '<p class="warn">Bu üründen 0 adet saydınız (rafta yok demek). Yanlışlıkla okuttuysanız "Sayımdan çıkar"a basın.</p>' : ''}
    ${buttons}
    ${t && t.mine !== null ? '<button data-act="remove" class="link">Bu telefonun sayımından çıkar</button>' : ''}
  </div>`;
}

// ---------- sayım işlemleri ----------
const mine = barcode => entries.find(e => e.uid === me.uid && e.barcode === barcode)?.qty ?? null;

function setMine(barcode, qty) {
  qty = Math.round(Math.min(Math.max(qty, 0), MAX_QTY) * 100) / 100;
  // Ekran hemen güncellensin diye yerel listeyi de değiştir; sunucudan gelen kayıt aynısını doğrular
  const e = entries.find(x => x.uid === me.uid && x.barcode === barcode);
  if (e) e.qty = qty; else entries.push({ uid: me.uid, device: me.device.name, barcode, qty });
  store.setEntry(current.id, barcode, qty);
  selected = barcode;
  refresh();
}

/** Okutulan / yazılan barkod: listede varsa bu telefonun sayısına 1 ekler; yoksa sormak için kartı gösterir. */
function scanned(raw) {
  const barcode = cleanBarcode(raw);
  if (!validBarcode(barcode)) return;
  if (inSale) return saleScanned(barcode);
  if (!product(barcode)) { selected = barcode; beep(false); renderCard(); $('#card').scrollIntoView({ block: 'nearest' }); return; }
  setMine(barcode, (mine(barcode) ?? 0) + 1);
  beep(true);
}

function search(text) {
  const found = $('#found');
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (!words.length) { found.innerHTML = ''; return []; }
  const hits = [];
  for (const [barcode, p] of catalog.items) {
    const hay = fold(p.name) + ' ' + barcode;
    if (words.every(w => hay.includes(w))) { hits.push(barcode); if (hits.length === 30) break; }
  }
  found.innerHTML = hits.map(b => inSale ? saleRow(b) : itemRow(b, product(b).name)).join('') || '<p class="center muted">Eşleşen ürün yok.</p>';
  return hits;
}

async function toggleCamera() {
  const btn = $('#btnCam'), cam = $('#cam');
  if (scanner) { closeCamera(); return; }
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  btn.disabled = true; btn.textContent = 'Kamera açılıyor…';
  try {
    cam.hidden = false;
    scanner = await startScanner($('#video'), code => {
      const now = Date.now();
      // Aynı barkod kameranın önünde dururken tekrar tekrar sayılmasın: 2 saniye beklet
      if (code === lastScan.code && now - lastScan.at < 2000) { lastScan.at = now; return; }
      lastScan = { code, at: now };
      scanned(code);
    });
    btn.textContent = 'Kamerayı kapat'; btn.classList.remove('primary');
    zoomLevel = 1; torchOn = false;
    $('#camHint').hidden = false;
    $('#btnZoom').hidden = !scanner.zoom; $('#btnZoom').textContent = 'Yakınlaştır';
    $('#btnTorch').hidden = !scanner.torch; $('#btnTorch').classList.remove('on');
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { }
  } catch (e) {
    cam.hidden = true; scanner = null; btn.textContent = 'Kamerayla okut';
    toast(e.name === 'NotAllowedError' ? 'Kamera izni verilmedi. Tarayıcı ayarlarından izin verin.' : 'Kamera açılamadı: ' + e.message);
  }
  btn.disabled = false;
}

function closeCamera() {
  scanner?.stop(); scanner = null;
  wakeLock?.release?.().catch(() => { }); wakeLock = null;
  const btn = $('#btnCam'), cam = $('#cam');
  if (cam) cam.hidden = true;
  if ($('#camHint')) $('#camHint').hidden = true;
  if (btn) { btn.textContent = 'Kamerayla okut'; btn.classList.add('primary'); }
}

function openCount(id) {
  const c = counts.find(x => x.id === id);
  if (!c) return;
  current = { id: c.id, title: c.title, kind: c.kind }; entries = []; selected = null; tab = isStall() ? 'taken' : 'counted';
  renderCount();
  stopEntries = store.watchEntries(current.id, (list, unsent = 0) => { entries = list; unsentEntries = unsent; refresh(); });
  if (isStall()) watchStall(c);
}

function leaveCount() {
  closeCamera(); stopEntries?.(); stopEntries = null; current = null; entries = []; unwatchStall();
  renderCounts();
}

// ---------- satış ----------
const tl = n => Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₺';
const lineTotal = i => Math.round(i.qty * i.price * 100) / 100;
const cartTotal = () => Math.round(cart.reduce((sum, i) => sum + lineTotal(i), 0) * 100) / 100;
const MAX_TOTAL = 10000000;

/** Yazılan tutarı sayıya çevirir ("249,90" ya da "249.90"); geçersizse null. */
function askAmount(question, current) {
  const text = prompt(question, String(current).replace('.', ','));
  if (text == null) return null;
  const n = Number(text.replace(/[₺\s]/g, '').replace(',', '.'));
  if (text.trim() === '' || !isFinite(n) || n < 0 || n > MAX_TOTAL) { toast('Geçerli bir tutar yazın (ör. 250 ya da 249,90).'); return null; }
  return Math.round(n * 100) / 100;
}

/** Bir satırın tutarını değiştirir: adet aynı kalır, birim fiyat tutara göre ayarlanır. */
function setLineTotal(line, total) { line.price = total / line.qty; }

/** Sepetin toplamını değiştirir: fark ürünlere tutarları oranında dağıtılır, satırların toplamı tam yazılan tutar olur. */
function setCartTotal(total) {
  const old = cartTotal(), cents = Math.round(total * 100);
  const weights = cart.map(i => old > 0 ? lineTotal(i) : i.qty), sum = weights.reduce((a, b) => a + b, 0);
  const big = weights.indexOf(Math.max(...weights));
  let given = 0;
  cart.forEach((line, k) => {
    if (k === big) return;
    const share = Math.round(cents * weights[k] / sum);
    setLineTotal(line, share / 100); given += share;
  });
  setLineTotal(cart[big], Math.max(0, cents - given) / 100);
}

/**
 * Sepeti kaydedilecek satırlara çevirir. Birim fiyatlar kuruşa yuvarlı olmalıdır (panel öyle okur); tutarı adede
 * tam bölünmeyen satır ikiye ayrılır: 3 adet 250 ₺ → 2 × 83,33 + 1 × 83,34. Böylece toplam kuruşu kuruşuna tutar.
 */
function saleItems() {
  const items = [];
  for (const i of cart) {
    const cents = Math.round(lineTotal(i) * 100), base = Math.floor(cents / i.qty), extra = cents - base * i.qty;
    if (i.qty - extra > 0) items.push({ barcode: i.barcode, name: i.name, qty: i.qty - extra, price: base / 100 });
    if (extra > 0) items.push({ barcode: i.barcode, name: i.name, qty: extra, price: (base + 1) / 100 });
  }
  return items;
}

function openSale() {
  // Tezgah ekranından gelindiyse o ekranı bırak
  closeCamera(); stopEntries?.(); stopEntries = null; current = null; entries = [];
  inSale = true; cart = []; pay = { method: 'Nakit', bank: '' };
  const st = activeStall();
  if (st) watchStall(st); else unwatchStall();
  app.innerHTML = `
    <header class="bar"><button data-act="back" aria-label="Geri">‹</button><div><b>Satış</b><small id="salehead"></small></div></header>
    <div id="cam" hidden><video id="video" muted playsinline></video><div class="aim"></div>
      <div class="camtools"><button data-act="zoom" id="btnZoom" hidden>Yakınlaştır</button><button data-act="torch" id="btnTorch" hidden>Işık</button></div></div>
    <p id="camHint" class="muted" hidden>Barkodu kırmızı çizgiye getirin, telefonu sabit tutun. Her okutma sepete 1 adet ekler.</p>
    <div class="row"><button data-act="camera" id="btnCam" class="primary">Kamerayla okut</button></div>
    <div class="row"><input id="q" placeholder="Barkod yazın ya da ürün adı arayın" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>
    <div id="found"></div>
    <div id="cart"></div>
    <div id="mysales"></div>`;
  renderSaleHead(); refreshSale();
  stopSales = store.watchMySales(list => { mySales = list; renderMySales(); });
}

function renderSaleHead() {
  const el = $('#salehead');
  if (el) el.textContent = me.device.name + (stall ? ` • Tezgah: ${stall.title}` : ' • açık tezgah listesi yok');
}

/** Sepetteki satır için uyarı: tezgah listesi varsa ona göre, yoksa dükkan stoğuna göre. */
function cartNote(i) {
  if (stall) {
    if (!stall.taken.has(i.barcode)) return ' • tezgah listesinde yok';
    return stallLeft(i.barcode) < i.qty ? ` • tezgahta ${num(stallLeft(i.barcode))} görünüyor` : '';
  }
  return product(i.barcode).stock < i.qty ? ` • stokta ${num(product(i.barcode).stock)} görünüyor` : '';
}

function leaveSale() {
  if (cart.length && !confirm('Sepetteki ürünler silinsin mi?')) return;
  closeCamera(); stopSales?.(); stopSales = null; inSale = false; cart = []; unwatchStall();
  renderCounts();
}

function saleRow(barcode) {
  const p = product(barcode);
  return `<button class="item" data-act="select" data-barcode="${esc(barcode)}">
    <span><b>${esc(p.name)}</b><small>${esc(barcode)} • ${stall ? (stall.taken.has(barcode) ? 'tezgahta ' + num(stallLeft(barcode)) : 'tezgah listesinde yok') : 'stokta ' + num(p.stock)}</small></span><span class="right"><b>${tl(p.price)}</b></span></button>`;
}

function addToCart(barcode, delta) {
  const p = product(barcode);
  if (!p) return;
  let line = cart.find(i => i.barcode === barcode);
  if (!line) { if (delta <= 0) return; cart.push(line = { barcode, name: p.name, price: p.price, qty: 0 }); }
  line.qty = Math.min(MAX_QTY, line.qty + delta);
  if (line.qty <= 0) cart = cart.filter(i => i !== line);
  refreshSale();
}

/** Satırın fiyatı ürün listesindeki fiyattan farklı mı (elle değiştirilmiş mi)? */
const changed = i => Math.abs(i.price - (product(i.barcode)?.price ?? i.price)) > 0.0001;

function saleScanned(barcode) {
  if (!product(barcode)) { beep(false); toast('Bu barkod ürün listesinde yok: ' + barcode); return; }
  addToCart(barcode, 1); beep(true);
}

function refreshSale() {
  const el = $('#cart');
  if (!el) return;
  if (!cart.length) { el.innerHTML = '<p class="center muted">Sepet boş. Ürün okutun ya da adını yazıp seçin.</p>'; return; }
  const needBank = pay.method !== 'Nakit', banks = catalog.banks ?? [];
  el.innerHTML = cart.map(i => `<div class="cartline">
      <div class="grow"><b>${esc(i.name)}</b><small>${num(i.qty)} × ${tl(i.price)}${changed(i) ? ` (liste ${tl(product(i.barcode).price)})` : ''}${cartNote(i)}</small></div>
      <button data-act="cminus" data-barcode="${esc(i.barcode)}" aria-label="Azalt">−</button><span class="qty">${num(i.qty)}</span><button data-act="cplus" data-barcode="${esc(i.barcode)}" aria-label="Artır">+</button>
      <button data-act="linesum" data-barcode="${esc(i.barcode)}" class="sum${changed(i) ? ' changed' : ''}" aria-label="Tutarı değiştir">${tl(lineTotal(i))}</button></div>`).join('')
    + `<div class="total"><span>${num(cart.reduce((n, i) => n + i.qty, 0))} adet ürün</span><button data-act="carttotal" aria-label="Toplamı değiştir">${tl(cartTotal())}</button></div>
    <p class="muted hint">Fiyatı değiştirmek için ürünün tutarına ya da toplama dokunun.</p>
    <label>Ödeme</label>
    <div class="row three">${['Nakit', 'Kart', 'Havale'].map(m => `<button data-act="pay" data-method="${m}" class="${pay.method === m ? 'primary' : ''}">${m}</button>`).join('')}</div>
    ${!needBank ? '' : banks.length
      ? `<select id="bank"><option value="">Banka seçin…</option>${banks.map(b => `<option${b === pay.bank ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select>`
      : '<p class="warn">Banka listesi gelmemiş. Panelden ürün listesi yeniden gönderilmeli.</p>'}
    <button data-act="savesale" class="primary save" ${!needBank || pay.bank ? '' : 'disabled'}>✔ Satışı kaydet — ${tl(cartTotal())}</button>
    <button data-act="clearcart" class="link">Sepeti boşalt</button>`;
}

function renderMySales() {
  const el = $('#mysales');
  if (!el) return;
  const recent = mySales.filter(x => Date.now() - x.at < 48 * 3600e3).sort((a, b) => b.at - a.at).slice(0, 15);
  el.innerHTML = !recent.length ? '' : '<hr><label>Bu telefondan girilen son satışlar</label>' + recent.map(x => `<div class="cartline">
      <div class="grow"><b>${tl(x.total)}</b><small>${esc(x.at.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }))} • ${esc(x.summary)}</small></div>
      <span class="badge ${x.status === 'accepted' ? 'ok' : x.status === 'rejected' ? 'bad' : x.unsent ? 'unsent' : 'wait'}">${x.status === 'accepted' ? 'Fiş #' + esc(x.receipt) : x.status === 'rejected' ? 'Reddedildi' : x.unsent ? 'İnternet bekliyor' : 'Onay bekliyor'}</span>
      ${x.status === 'pending' ? `<button data-act="delsale" data-id="${esc(x.id)}" class="link">Sil</button>` : ''}</div>`).join('');
}

// ---------- olaylar ----------
app.addEventListener('click', async ev => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  try {
    if (act === 'register') {
      const name = $('#name').value.trim();
      if (name.length < 2) return toast('Telefona bir ad yazın.');
      el.disabled = true; await store.register(name);
    } else if (act === 'reload') location.reload();
    else if (act === 'create') {
      const isSt = el.dataset.kind === 'stall', today = new Date().toLocaleDateString('tr-TR');
      const title = prompt(isSt ? 'Tezgah listesinin adı:' : 'Stok sayımının adı:', (isSt ? 'Tezgah ' : 'Sayım ') + today)?.trim().slice(0, 60);
      if (!title) return;
      await store.createCount(title, isSt ? 'stall' : 'stock'); toast(isSt ? 'Tezgah listesi başlatıldı. Açıp götürdüklerinizi okutun.' : 'Sayım başlatıldı.');
    } else if (act === 'open') openCount(el.dataset.id);
    else if (act === 'back') inSale ? leaveSale() : leaveCount();
    else if (act === 'sale') openSale();
    else if (act === 'select' && inSale) { $('#q').value = ''; $('#found').innerHTML = ''; addToCart(el.dataset.barcode, 1); }
    else if (act === 'cplus') addToCart(el.dataset.barcode, 1);
    else if (act === 'cminus') addToCart(el.dataset.barcode, -1);
    else if (act === 'linesum') {
      const line = cart.find(i => i.barcode === el.dataset.barcode);
      const total = line && askAmount(`${line.name} (${num(line.qty)} adet) için tutar:`, lineTotal(line));
      if (total != null && line) { setLineTotal(line, total); refreshSale(); }
    } else if (act === 'carttotal') {
      const total = cart.length ? askAmount('Satışın yeni toplamı:', cartTotal()) : null;
      if (total != null) { setCartTotal(total); refreshSale(); }
    }
    else if (act === 'clearcart') { if (confirm('Sepet boşaltılsın mı?')) { cart = []; refreshSale(); } }
    else if (act === 'pay') { pay = { method: el.dataset.method, bank: pay.bank }; refreshSale(); }
    else if (act === 'savesale') {
      if (!cart.length) return;
      if (pay.method !== 'Nakit' && !pay.bank) return toast('Banka seçin.');
      if (!confirm(`${tl(cartTotal())} tutarındaki satış kaydedilsin mi?\n\nÖdeme: ${pay.method}${pay.method === 'Nakit' ? '' : ' – ' + pay.bank}`)) return;
      store.createSale({ items: saleItems(), total: cartTotal(), method: pay.method, bank: pay.method === 'Nakit' ? '' : pay.bank, ...(stall ? { stall: stall.id } : {}) });
      cart = []; pay = { method: 'Nakit', bank: '' }; refreshSale();
      toast(navigator.onLine ? 'Satış kaydedildi. Panelde onaylanınca fişe dönüşür.' : 'Satış telefona kaydedildi. İnternet gelince kendiliğinden gönderilir.');
    } else if (act === 'delsale') { if (confirm('Onay bekleyen bu satış silinsin mi?')) store.deleteSale(el.dataset.id); }
    else if (act === 'camera') await toggleCamera();
    else if (act === 'zoom' && scanner?.zoom) {
      // 1× → 2× → 3× → 1× (telefonun izin verdiği kadar)
      zoomLevel = zoomLevel >= 3 || scanner.zoom.min * (zoomLevel + 1) > scanner.zoom.max ? 1 : zoomLevel + 1;
      scanner.zoom.set(Math.max(scanner.zoom.min, 1) * zoomLevel);
      el.textContent = zoomLevel === 1 ? 'Yakınlaştır' : zoomLevel + '×';
    } else if (act === 'torch' && scanner?.torch) { torchOn = !torchOn; scanner.torch(torchOn); el.classList.toggle('on', torchOn); }
    else if (act === 'tab') { tab = el.dataset.tab; refresh(); }
    else if (act === 'select') { selected = el.dataset.barcode; $('#q').value = ''; $('#found').innerHTML = ''; renderCard(); $('#card').scrollIntoView({ block: 'nearest' }); }
    else if (act === 'plus') { audio ??= new (window.AudioContext || window.webkitAudioContext)(); setMine(selected, (mine(selected) ?? 0) + 1); beep(true); }
    else if (act === 'minus') setMine(selected, (mine(selected) ?? 0) - 1);
    else if (act === 'setqty') {
      const answer = prompt(isStall() ? 'Bu telefonla tezgaha götürülen adet:' : 'Bu telefonda sayılan adet:', String(mine(selected) ?? 0).replace('.', ','));
      if (answer === null) return;
      const qty = Number(answer.trim().replace(',', '.'));
      if (!Number.isFinite(qty) || qty < 0 || qty > MAX_QTY) return toast('Geçerli bir adet yazın.');
      setMine(selected, qty);
    } else if (act === 'remove') {
      entries = entries.filter(e => !(e.uid === me.uid && e.barcode === selected));
      store.removeEntry(current.id, selected); refresh();
    }
  } catch (e) { el.disabled = false; toast('Yapılamadı: ' + e.message); }
});

app.addEventListener('input', ev => { if (ev.target.id === 'q') search(ev.target.value); });
app.addEventListener('change', ev => { if (ev.target.id === 'bank') { pay.bank = ev.target.value; refreshSale(); } });
app.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return;
  if (ev.target.id === 'name') return $('[data-act=register]').click();
  if (ev.target.id !== 'q') return;
  // Enter: tam barkod yazıldıysa (ya da el tipi okuyucuyla okutulduysa) doğrudan sayar
  const text = cleanBarcode(ev.target.value);
  if (!text) return;
  if (product(text) || /^\d{6,}$/.test(text)) { ev.target.value = ''; $('#found').innerHTML = ''; scanned(text); return; }
  const hits = search(ev.target.value);
  if (hits.length === 1) { ev.target.value = ''; $('#found').innerHTML = ''; if (inSale) addToCart(hits[0], 1); else { selected = hits[0]; renderCard(); } }
});

window.addEventListener('sayim-hata', ev => toast('Kaydedilemedi: ' + ev.detail));
document.addEventListener('visibilitychange', () => { if (document.hidden && scanner) closeCamera(); });
