// Deneme kaydı: hiçbir yere bağlanmaz. Veriler tarayıcıda durur; aynı tarayıcının her sekmesi ayrı bir telefon sayılır.
// index.html?demo  (onay ekranını görmek için: ?demo&onay=bekle)
const KEY = 'sayim-demo';
const read = () => ({ sales: [], ...JSON.parse(localStorage.getItem(KEY) || '{"devices":{},"counts":[],"entries":{}}') });

export function create() {
  const chan = new BroadcastChannel(KEY);
  const listeners = new Set();
  const notify = () => listeners.forEach(f => f());
  chan.onmessage = notify;
  const write = data => { localStorage.setItem(KEY, JSON.stringify(data)); chan.postMessage(1); notify(); };
  const uid = sessionStorage.getItem(KEY + '-uid') || (() => { const v = 'tel' + Math.random().toString(36).slice(2, 8); sessionStorage.setItem(KEY + '-uid', v); return v; })();
  const waitApproval = new URLSearchParams(location.search).get('onay') === 'bekle';
  const watch = fn => { listeners.add(fn); fn(); return () => listeners.delete(fn); };
  const name = () => read().devices[uid]?.name ?? '';

  return {
    start: onState => watch(() => onState({ uid, device: read().devices[uid] ?? null })),
    async register(n) { const d = read(); d.devices[uid] = { name: n, approved: !waitApproval }; write(d); },
    async loadCatalog() {
      const rows = [['8690001000011', 'Çelik Kolye Kalp', 12], ['8690001000028', 'Gümüş Küpe Yıldız', 7], ['8690001000035', 'Saç Tokası Kadife', 40],
        ['8690001000042', 'Bileklik Deri Kahve', 5], ['8690001000059', 'Yüzük Ayarlanabilir', 18], ['8690001000066', 'Anahtarlık Ayıcık', 0],
        ['1001', 'Kolye Zincir İnce', 3], ['1002', 'Küpe Halka Büyük', 9]];
      return { items: new Map(rows.map(([b, n, s], i) => [b, { name: n, stock: s, price: 50 + i * 37.5 }])), updatedAt: new Date(), banks: ['Ziraat', 'Garanti'] };
    },
    watchCounts: cb => watch(() => cb(read().counts.filter(c => c.status === 'open').map(c => ({ ...c, kind: c.kind === 'stall' ? 'stall' : 'stock', createdAt: new Date(c.createdAt) })).reverse())),
    async createCount(title, kind) { const d = read(); d.counts.push({ id: 'c' + Date.now(), title, kind, status: 'open', createdAt: Date.now() }); write(d); },
    watchStallSales: (stallId, cb) => watch(() => cb(read().sales.filter(x => x.stall === stallId).map(x => ({ status: x.status, items: x.items })))),
    watchEntries: (countId, cb) => watch(() => cb(Object.values(read().entries[countId] ?? {}))),
    setEntry(countId, barcode, qty) { const d = read(); (d.entries[countId] ??= {})[`${uid}_${barcode}`] = { uid, device: name(), barcode, qty }; write(d); },
    createSale(sale) { const d = read(); d.sales.push({ ...sale, id: 's' + Date.now(), uid, status: 'pending', at: Date.now() }); write(d); },
    watchMySales: cb => watch(() => cb(read().sales.filter(x => x.uid === uid).map(x => ({ id: x.id, total: x.total, status: x.status, receipt: x.receipt, at: new Date(x.at), summary: x.items.map(i => i.name + (i.qty !== 1 ? ' ×' + i.qty : '')).join(', ') })))),
    deleteSale(id) { const d = read(); d.sales = d.sales.filter(x => x.id !== id); write(d); },
    removeEntry(countId, barcode) { const d = read(); delete d.entries[countId]?.[`${uid}_${barcode}`]; write(d); }
  };
}
