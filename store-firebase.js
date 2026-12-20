// Firebase (Firestore) üzerindeki ortak kayıt. Sürüm sabit tutulur; kitaplık Google'ın kendi adresinden gelir.
const V = '10.12.2';
const base = `https://www.gstatic.com/firebasejs/${V}/`;

export async function create(config) {
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')
  ]);
  const app = initializeApp(config);
  // Yerel önbellek: çekmeyen yerde sayılanlar telefonda tutulur, bağlantı gelince kendiliğinden gönderilir
  const db = fs.initializeFirestore(app, { localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) });
  const au = auth.getAuth(app);
  let uid = null, deviceName = '';
  const fail = e => window.dispatchEvent(new CustomEvent('sayim-hata', { detail: e.message }));
  // Telefon yer açmak için bekleyen kayıtları silmesin (internetsiz sayılan / satılan ürünler burada durur)
  navigator.storage?.persist?.().catch(() => { });

  const parseCatalog = snap => {
    const items = new Map(); let updatedAt = null, banks = [];
    snap.forEach(d => {
      const data = d.data();
      if (data.updatedAt?.toDate) updatedAt = data.updatedAt.toDate();
      if (Array.isArray(data.banks) && data.banks.length) banks = data.banks;
      // Her ürün "barkod \t ad \t stok \t satış fiyatı" satırıdır (az yer tutsun diye tek belge içinde liste)
      for (const row of data.rows ?? []) { const [barcode, name, stock, price] = row.split('\t'); items.set(barcode, { name, stock: Number(stock) || 0, price: Number(price) || 0 }); }
    });
    return { items, updatedAt, banks };
  };

  return {
    start(onState) {
      let stopDevice = null;
      auth.onAuthStateChanged(au, user => {
        stopDevice?.(); stopDevice = null;
        if (!user) { auth.signInAnonymously(au).catch(e => onState({ uid: null, device: null, error: e.message })); return; }
        uid = user.uid;
        stopDevice = fs.onSnapshot(fs.doc(db, 'devices', uid),
          snap => { const d = snap.exists() ? snap.data() : null; deviceName = d?.name ?? ''; onState({ uid, device: d && { name: d.name, approved: d.approved === true } }); },
          e => onState({ uid, device: null, error: e.message }));
      });
    },
    register: name => fs.setDoc(fs.doc(db, 'devices', uid), { name, approved: false, createdAt: fs.serverTimestamp() }),
    // Önce telefonda saklı liste kullanılır (internetsiz de hemen açılır); internet varsa arkadan yenisi alınır
    async loadCatalog(onUpdate) {
      const col = fs.collection(db, 'catalog');
      let cached = null;
      try { const snap = await fs.getDocsFromCache(col); if (!snap.empty) cached = parseCatalog(snap); } catch { }
      if (!cached) return parseCatalog(await fs.getDocs(col));
      fs.getDocsFromServer(col).then(snap => {
        const fresh = parseCatalog(snap);
        if (fresh.items.size && fresh.updatedAt?.getTime() !== cached.updatedAt?.getTime()) onUpdate?.(fresh);
      }).catch(() => { });
      return cached;
    },
    watchCounts: cb => fs.onSnapshot(fs.query(fs.collection(db, 'counts'), fs.where('status', '==', 'open')), snap =>
      cb(snap.docs.map(d => ({ id: d.id, title: d.data().title, status: d.data().status, kind: d.data().kind === 'stall' ? 'stall' : 'stock', createdAt: d.data().createdAt?.toDate?.() ?? new Date() }))
        .sort((a, b) => b.createdAt - a.createdAt))),
    // Beklemeden döner (internet yokken de sayım başlatılabilsin)
    // kind: 'stall' = tezgah listesi (stoğa işlenmez), yoksa stok sayımı
    createCount(title, kind) {
      fs.addDoc(fs.collection(db, 'counts'), { title, status: 'open', createdAt: fs.serverTimestamp(), createdBy: deviceName, ...(kind === 'stall' ? { kind } : {}) }).catch(fail);
    },
    // Bir tezgah listesinden yapılan bütün satışlar (bütün telefonlar): tezgahta kalanı hesaplamak için
    watchStallSales: (stallId, cb) => fs.onSnapshot(fs.query(fs.collection(db, 'sales'), fs.where('stall', '==', stallId)),
      snap => cb(snap.docs.map(d => ({ status: d.data().status, items: d.data().items ?? [] }))),
      e => fail({ message: 'tezgah satışları okunamadı (' + e.code + ')' })),
    // İkinci değer: henüz sunucuya gönderilememiş (telefonda bekleyen) kayıt sayısı
    watchEntries: (countId, cb) => fs.onSnapshot(fs.collection(db, 'counts', countId, 'entries'), { includeMetadataChanges: true },
      snap => cb(snap.docs.map(d => d.data()), snap.docs.filter(d => d.metadata.hasPendingWrites).length)),
    // Beklemeden döner: yazı önce telefona kaydedilir, sunucuya arka planda gider
    setEntry(countId, barcode, qty) {
      fs.setDoc(fs.doc(db, 'counts', countId, 'entries', `${uid}_${barcode}`), { uid, device: deviceName, barcode, qty, at: fs.Timestamp.now() })
        .catch(fail);
    },
    // Satış: onay bekleyen kayıt olarak yazılır; fişe çevirmek yalnızca yönetici panelinden yapılır
    createSale(sale) {
      fs.addDoc(fs.collection(db, 'sales'), { ...sale, uid, device: deviceName, status: 'pending', at: fs.Timestamp.now() })
        .catch(fail);
    },
    watchMySales: cb => fs.onSnapshot(fs.query(fs.collection(db, 'sales'), fs.where('uid', '==', uid)), { includeMetadataChanges: true }, snap =>
      cb(snap.docs.map(d => { const x = d.data(); return { id: d.id, total: x.total, status: x.status, receipt: x.receipt, unsent: d.metadata.hasPendingWrites, at: x.at?.toDate?.() ?? new Date(), summary: (x.items ?? []).map(i => i.name + (i.qty !== 1 ? ' ×' + i.qty : '')).join(', ') }; }))),
    deleteSale(id) {
      fs.deleteDoc(fs.doc(db, 'sales', id)).catch(fail);
    },
    removeEntry(countId, barcode) {
      fs.deleteDoc(fs.doc(db, 'counts', countId, 'entries', `${uid}_${barcode}`))
        .catch(fail);
    }
  };
}
