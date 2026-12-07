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
    async loadCatalog() {
      const snap = await fs.getDocs(fs.collection(db, 'catalog'));
      const items = new Map(); let updatedAt = null, banks = [];
      snap.forEach(d => {
        const data = d.data();
        if (data.updatedAt?.toDate) updatedAt = data.updatedAt.toDate();
        if (Array.isArray(data.banks) && data.banks.length) banks = data.banks;
        // Her ürün "barkod \t ad \t stok \t satış fiyatı" satırıdır (az yer tutsun diye tek belge içinde liste)
        for (const row of data.rows ?? []) { const [barcode, name, stock, price] = row.split('\t'); items.set(barcode, { name, stock: Number(stock) || 0, price: Number(price) || 0 }); }
      });
      return { items, updatedAt, banks };
    },
    watchCounts: cb => fs.onSnapshot(fs.query(fs.collection(db, 'counts'), fs.where('status', '==', 'open')), snap =>
      cb(snap.docs.map(d => ({ id: d.id, title: d.data().title, status: d.data().status, createdAt: d.data().createdAt?.toDate?.() ?? new Date() }))
        .sort((a, b) => b.createdAt - a.createdAt))),
    createCount: title => fs.addDoc(fs.collection(db, 'counts'), { title, status: 'open', createdAt: fs.serverTimestamp(), createdBy: deviceName }),
    watchEntries: (countId, cb) => fs.onSnapshot(fs.collection(db, 'counts', countId, 'entries'), snap => cb(snap.docs.map(d => d.data()))),
    // Beklemeden döner: yazı önce telefona kaydedilir, sunucuya arka planda gider
    setEntry(countId, barcode, qty) {
      fs.setDoc(fs.doc(db, 'counts', countId, 'entries', `${uid}_${barcode}`), { uid, device: deviceName, barcode, qty, at: fs.serverTimestamp() })
        .catch(e => window.dispatchEvent(new CustomEvent('sayim-hata', { detail: e.message })));
    },
    // Satış: onay bekleyen kayıt olarak yazılır; fişe çevirmek yalnızca yönetici panelinden yapılır
    createSale(sale) {
      fs.addDoc(fs.collection(db, 'sales'), { ...sale, uid, device: deviceName, status: 'pending', at: fs.serverTimestamp() })
        .catch(e => window.dispatchEvent(new CustomEvent('sayim-hata', { detail: e.message })));
    },
    watchMySales: cb => fs.onSnapshot(fs.query(fs.collection(db, 'sales'), fs.where('uid', '==', uid)), snap =>
      cb(snap.docs.map(d => { const x = d.data(); return { id: d.id, total: x.total, status: x.status, receipt: x.receipt, at: x.at?.toDate?.() ?? new Date(), summary: (x.items ?? []).map(i => i.name + (i.qty !== 1 ? ' ×' + i.qty : '')).join(', ') }; }))),
    deleteSale(id) {
      fs.deleteDoc(fs.doc(db, 'sales', id)).catch(e => window.dispatchEvent(new CustomEvent('sayim-hata', { detail: e.message })));
    },
    removeEntry(countId, barcode) {
      fs.deleteDoc(fs.doc(db, 'counts', countId, 'entries', `${uid}_${barcode}`))
        .catch(e => window.dispatchEvent(new CustomEvent('sayim-hata', { detail: e.message })));
    }
  };
}
