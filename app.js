import { createStore } from './store.js';
import { startScanner } from './scanner.js';

const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n).toLocaleString('tr-TR', { maximumFractionDigits: 2 });
const fold = s => String(s).toLocaleLowerCase('tr-TR');
const MAX_QTY = 100000;

let store, me = { uid: null, device: null };
let catalog = null;            // { items: Map(barkod → { name, stock }), updatedAt }
let counts = [];               // açık sayımlar
let current = null;            // içinde bulunulan sayım { id, title }
let entries = [];              // o sayımdaki bütün telefonların kayıtları
let totals = new Map();        // barkod → { total, mine (yoksa null), by: Map(telefon adı → adet) }
let selected = null;           // ekrandaki kartın barkodu
let tab = 'counted';
let stopCounts = null, stopEntries = null, scanner = null, wakeLock = null, audio = null;
let zoomLevel = 1, torchOn = false;
let lastScan = { code: '', at: 0 };
// Satış ekranı
let inSale = false, cart = [], pay = { method: 'Nakit', bank: '' }, mySales = [], stopSales = null;

// ---------- küçük yardımcılar ----------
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

// ---------- açılış ----------
(async function main() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => { });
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
  try { catalog = await store.loadCatalog(); }
  catch (e) { app.innerHTML = `<section class="box"><h1>Ürün listesi alınamadı</h1><p class="muted">${esc(e.message)}</p><button data-act="reload" class="primary">Tekrar dene</button></section>`; return; }
  stopCounts?.();
  stopCounts = store.watchCounts(list => {
    counts = list;
    if (!current) { if (!inSale) renderCounts(); }
    else if (!list.some(c => c.id === current.id)) { toast('Bu sayım yönetici tarafından kapatıldı.'); leaveCount(); }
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
  const today = new Date().toLocaleDateString('tr-TR');
  app.innerHTML = `<section class="box">
    <h1>Mavi Salıncak</h1>
    <button data-act="sale" class="primary big">Satış yap<small>Ürünleri okutup satışı kaydedin; panelde onaylanınca fişe dönüşür</small></button>
    <h1>Sayımlar</h1>
    <p class="muted">${esc(me.device.name)} • ${num(catalog.items.size)} ürün • liste: ${esc(when)}</p>
    ${catalog.items.size === 0 ? '<p class="warn">Ürün listesi henüz gönderilmemiş. Yönetici panelinden "Ürün listesini gönder" yapılmalı.</p>' : ''}
    ${counts.length ? counts.map(c => `<button class="big" data-act="open" data-id="${esc(c.id)}">${esc(c.title)}<small>${esc(c.createdAt.toLocaleDateString('tr-TR'))}</small></button>`).join('')
      : '<p>Açık sayım yok. Aşağıdan yeni bir sayım başlatın.</p>'}
    <hr>
    <label for="title">Yeni sayım</label>
    <input id="title" maxlength="60" value="Sayım ${esc(today)}" autocomplete="off">
    <button data-act="create">Yeni sayım başlat</button>
  </section>`;
}

function renderCount() {
  app.innerHTML = `
    <header class="bar"><button data-act="back" aria-label="Geri">‹</button><div><b>${esc(current.title)}</b><small id="stats"></small></div></header>
    <div id="cam" hidden><video id="video" muted playsinline></video><div class="aim"></div>
      <div class="camtools"><button data-act="zoom" id="btnZoom" hidden>Yakınlaştır</button><button data-act="torch" id="btnTorch" hidden>Işık</button></div></div>
    <p id="camHint" class="muted" hidden>Barkodu kırmızı çizgiye getirin, telefonu sabit tutun. Okumazsa telefonu biraz uzaklaştırın (çok yakında kamera netleyemez); varsa "Yakınlaştır"a basın.</p>
    <div class="row"><button data-act="camera" id="btnCam" class="primary">Kamerayla okut</button></div>
    <div class="row"><input id="q" placeholder="Barkod yazın ya da ürün adı arayın" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>
    <div id="found"></div>
    <div id="card"></div>
    <nav class="tabs">
      <button data-act="tab" data-tab="counted"></button><button data-act="tab" data-tab="diff"></button><button data-act="tab" data-tab="missing"></button>
    </nav>
    <div id="list"></div>`;
  refresh();
}

/** Sayım ekranının değişen kısımlarını günceller (kamera görüntüsüne dokunmadan). */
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
  const phones = new Set(entries.map(e => e.uid)).size;
  $('#stats').textContent = `${num(totals.size)} ürün sayıldı • ${phones} telefon`;

  const counted = [...totals.keys()];
  const diff = counted.filter(b => totals.get(b).total !== (product(b)?.stock ?? 0));
  const missing = [...catalog.items.keys()].filter(b => !totals.has(b) && product(b).stock !== 0);
  const labels = { counted: `Sayılan (${num(counted.length)})`, diff: `Farklı (${num(diff.length)})`, missing: `Sayılmayan (${num(missing.length)})` };
  for (const b of app.querySelectorAll('.tabs button')) { b.textContent = labels[b.dataset.tab]; b.classList.toggle('on', b.dataset.tab === tab); }

  const rows = { counted, diff, missing }[tab].map(b => ({ b, name: product(b)?.name ?? 'Listede olmayan barkod' }))
    .sort((x, y) => x.name.localeCompare(y.name, 'tr'));
  const LIMIT = 200;
  $('#list').innerHTML = (rows.length ? '' : `<p class="center muted">${tab === 'counted' ? 'Henüz ürün sayılmadı.' : 'Bu listede ürün yok.'}</p>`)
    + rows.slice(0, LIMIT).map(({ b, name }) => itemRow(b, name)).join('')
    + (rows.length > LIMIT ? `<p class="center muted">İlk ${LIMIT} ürün gösteriliyor (toplam ${num(rows.length)}). Aramak için yukarıdaki kutuyu kullanın.</p>` : '');
  renderCard();
}

function itemRow(barcode, name) {
  const t = totals.get(barcode), stock = product(barcode)?.stock ?? 0;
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
  const d = t ? t.total - stock : null;
  const others = t ? [...t.by].map(([n, q]) => `${esc(n)}: ${num(q)}`).join(' • ') : '';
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
    <div class="row three">
      <button data-act="minus" ${t?.mine ? '' : 'disabled'}>−1</button>
      <button data-act="plus" class="primary">+1</button>
      <button data-act="setqty">Adet yaz</button>
    </div>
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
  current = { id: c.id, title: c.title }; entries = []; selected = null; tab = 'counted';
  renderCount();
  stopEntries = store.watchEntries(current.id, list => { entries = list; refresh(); });
}

function leaveCount() {
  closeCamera(); stopEntries?.(); stopEntries = null; current = null; entries = [];
  renderCounts();
}

// ---------- satış ----------
const tl = n => Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₺';
const lineTotal = i => Math.round(i.qty * i.price * 100) / 100;
const cartTotal = () => Math.round(cart.reduce((sum, i) => sum + lineTotal(i), 0) * 100) / 100;

function openSale() {
  inSale = true; cart = []; pay = { method: 'Nakit', bank: '' };
  app.innerHTML = `
    <header class="bar"><button data-act="back" aria-label="Geri">‹</button><div><b>Satış</b><small>${esc(me.device.name)}</small></div></header>
    <div id="cam" hidden><video id="video" muted playsinline></video><div class="aim"></div>
      <div class="camtools"><button data-act="zoom" id="btnZoom" hidden>Yakınlaştır</button><button data-act="torch" id="btnTorch" hidden>Işık</button></div></div>
    <p id="camHint" class="muted" hidden>Barkodu kırmızı çizgiye getirin, telefonu sabit tutun. Her okutma sepete 1 adet ekler.</p>
    <div class="row"><button data-act="camera" id="btnCam" class="primary">Kamerayla okut</button></div>
    <div class="row"><input id="q" placeholder="Barkod yazın ya da ürün adı arayın" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>
    <div id="found"></div>
    <div id="cart"></div>
    <div id="mysales"></div>`;
  refreshSale();
  stopSales = store.watchMySales(list => { mySales = list; renderMySales(); });
}

function leaveSale() {
  if (cart.length && !confirm('Sepetteki ürünler silinsin mi?')) return;
  closeCamera(); stopSales?.(); stopSales = null; inSale = false; cart = [];
  renderCounts();
}

function saleRow(barcode) {
  const p = product(barcode);
  return `<button class="item" data-act="select" data-barcode="${esc(barcode)}">
    <span><b>${esc(p.name)}</b><small>${esc(barcode)} • stokta ${num(p.stock)}</small></span><span class="right"><b>${tl(p.price)}</b></span></button>`;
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
      <div class="grow"><b>${esc(i.name)}</b><small>${num(i.qty)} × ${tl(i.price)}${product(i.barcode).stock < i.qty ? ' • stokta ' + num(product(i.barcode).stock) + ' görünüyor' : ''}</small></div>
      <button data-act="cminus" data-barcode="${esc(i.barcode)}" aria-label="Azalt">−</button><span class="qty">${num(i.qty)}</span><button data-act="cplus" data-barcode="${esc(i.barcode)}" aria-label="Artır">+</button>
      <b class="sum">${tl(lineTotal(i))}</b></div>`).join('')
    + `<div class="total"><span>${num(cart.reduce((n, i) => n + i.qty, 0))} adet ürün</span><b>${tl(cartTotal())}</b></div>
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
      <span class="badge ${x.status === 'accepted' ? 'ok' : x.status === 'rejected' ? 'bad' : 'wait'}">${x.status === 'accepted' ? 'Fiş #' + esc(x.receipt) : x.status === 'rejected' ? 'Reddedildi' : 'Onay bekliyor'}</span>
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
      const title = $('#title').value.trim();
      if (!title) return toast('Sayıma bir ad yazın.');
      el.disabled = true; await store.createCount(title); toast('Sayım başlatıldı.');
    } else if (act === 'open') openCount(el.dataset.id);
    else if (act === 'back') inSale ? leaveSale() : leaveCount();
    else if (act === 'sale') openSale();
    else if (act === 'select' && inSale) { $('#q').value = ''; $('#found').innerHTML = ''; addToCart(el.dataset.barcode, 1); }
    else if (act === 'cplus') addToCart(el.dataset.barcode, 1);
    else if (act === 'cminus') addToCart(el.dataset.barcode, -1);
    else if (act === 'clearcart') { if (confirm('Sepet boşaltılsın mı?')) { cart = []; refreshSale(); } }
    else if (act === 'pay') { pay = { method: el.dataset.method, bank: pay.bank }; refreshSale(); }
    else if (act === 'savesale') {
      if (!cart.length) return;
      if (pay.method !== 'Nakit' && !pay.bank) return toast('Banka seçin.');
      if (!confirm(`${tl(cartTotal())} tutarındaki satış kaydedilsin mi?\n\nÖdeme: ${pay.method}${pay.method === 'Nakit' ? '' : ' – ' + pay.bank}`)) return;
      store.createSale({ items: cart.map(i => ({ barcode: i.barcode, name: i.name, qty: i.qty, price: i.price })), total: cartTotal(), method: pay.method, bank: pay.method === 'Nakit' ? '' : pay.bank });
      cart = []; pay = { method: 'Nakit', bank: '' }; refreshSale();
      toast('Satış kaydedildi. Panelde onaylanınca fişe dönüşür.');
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
      const answer = prompt('Bu telefonda sayılan adet:', String(mine(selected) ?? 0).replace('.', ','));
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
