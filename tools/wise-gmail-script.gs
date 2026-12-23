/**
 * Wise → DAR: catat uang masuk lewat Wise sebagai pemasukan /dar (ke GoPay), otomatis.
 *
 * Dipasang SEKALI di Google Apps Script akun Gmail yang menerima email Wise
 * ("<nama> has sent you 150,000 IDR."). Tiap 30 menit script ini membaca email Wise 14 hari
 * terakhir dan mengirimnya ke https://invoicesus.vercel.app/api/wise-income. Server mencatat
 * tiap email sekali saja, jadi aman dikirim berulang. Isi email lain tidak dibaca.
 *
 * Cara pasang:
 * 1. Buka https://script.google.com (login dengan akun Gmail yang menerima email Wise) → Proyek baru.
 * 2. Hapus isi Code.gs, tempel seluruh file ini, simpan.
 * 3. Setelan proyek (ikon gerigi) → Properti skrip → Tambah: WISE_SYNC_SECRET = kode rahasia
 *    yang sama dengan WISE_SYNC_SECRET di Vercel.
 * 4. Pilih fungsi "pasang" di atas → Jalankan → izinkan akses Gmail. Selesai.
 */
const WISE_URL = 'https://invoicesus.vercel.app/api/wise-income';
const WISE_QUERY = 'from:noreply@wise.com subject:"You got paid" newer_than:14d';

function pasang() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'kirimWise')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('kirimWise').timeBased().everyMinutes(30).create();
  kirimWise();
}

// "150,000" → 150000; "1,250.50" → 1250.5
function angka_(s) {
  return Number(String(s).replace(/,/g, ''));
}

function kirimWise() {
  const secret = PropertiesService.getScriptProperties().getProperty('WISE_SYNC_SECRET');
  if (!secret) throw new Error('Isi dulu properti skrip WISE_SYNC_SECRET');
  const items = [];
  GmailApp.search(WISE_QUERY, 0, 100).forEach(thread => {
    thread.getMessages().forEach(m => {
      if (!/noreply@wise\.com/i.test(m.getFrom())) return;
      const body = m.getPlainBody();
      const hit = body.match(/has sent you\s+([\d.,]+)\s*([A-Z]{3})/);
      if (!hit) return;
      const subj = m.getSubject().match(/You got paid by\s+(.+)/i);
      const who = body.match(/#?\s*([^\n|#]+?)\s+has sent you/);
      items.push({
        id: m.getId(),
        date: Utilities.formatDate(m.getDate(), 'Africa/Cairo', 'yyyy-MM-dd'),
        amount: angka_(hit[1]),
        currency: hit[2],
        from: ((subj && subj[1]) || (who && who[1]) || '').trim(),
      });
    });
  });
  if (!items.length) { Logger.log('Tidak ada email Wise baru'); return; }
  const r = UrlFetchApp.fetch(WISE_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({ items: items }),
    muteHttpExceptions: true,
  });
  Logger.log(r.getResponseCode() + ' ' + r.getContentText());
}
