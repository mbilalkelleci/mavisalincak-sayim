// Ortak kayıt (sunucu) seçimi.
//   ?demo  → hiçbir yere bağlanmaz; aynı tarayıcıdaki sekmeler birbirinin "telefonu" olur (deneme için)
//   yoksa  → config.js içindeki Firebase projesine bağlanır
//
// Her iki kayıt da aynı işlevleri sunar:
//   start(onState)                  onState({ uid, device })  device: null | { name, approved }
//   register(name)                  bu telefonu adıyla kaydeder (onay bekler)
//   loadCatalog()                   { items: Map(barkod → { name, stock, price }), updatedAt, banks: [ad] }
//   createSale({ items: [{ barcode, name, qty, price }], total, method, bank })   onay bekleyen satış
//   watchMySales(cb) → durdur()     cb([{ id, total, status, receipt, at, summary }])  bu telefonun satışları
//   deleteSale(id)                  onay bekleyen kendi satışını siler
//   watchCounts(cb) → durdur()      cb([{ id, title, status, createdAt }])
//   createCount(title)
//   watchStallSales(stallId, cb)  → o tezgah listesinden yapılan satışlar [{ status, items: [{ barcode, qty }] }]
//   watchEntries(countId, cb) → durdur()   cb([{ uid, device, barcode, qty }])
//   setEntry(countId, barcode, qty) bu telefonun o ürün için saydığı adet (toplam değil, bu telefonun payı)
//   removeEntry(countId, barcode)   bu telefonun o ürünle ilgili kaydını siler ("0 saydım" değil, "hiç saymadım")

export async function createStore() {
  if (new URLSearchParams(location.search).has('demo')) return (await import('./store-demo.js')).create();
  const { firebaseConfig } = await import('./config.js');
  if (!firebaseConfig || !firebaseConfig.projectId) return null;
  return (await import('./store-firebase.js')).create(firebaseConfig);
}
