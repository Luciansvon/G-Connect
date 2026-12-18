// Satu-satunya sumber kebenaran untuk format blok aksi.
// Dipakai content script dan panel supaya format tidak pernah berbeda.
globalThis.GeminiDuty = (() => {
  const ACTIONS = {
    lihat_folder: { risiko: 'rendah', label: 'Lihat folder' },
    baca_file: { risiko: 'rendah', label: 'Baca file' },
    tulis_file: { risiko: 'sedang', label: 'Tulis file' },
    buka_aplikasi: { risiko: 'sedang', label: 'Buka aplikasi' },
    jalankan_perintah: { risiko: 'tinggi', label: 'Jalankan perintah' },
  };

  // Ambil objek JSON pertama yang seimbang kurung kurawalnya.
  function sliceJson(text) {
    const start = text.indexOf('{');
    if (start === -1) return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  function parseBlock(text) {
    if (!text || typeof text !== 'string') return null;
    const json = sliceJson(text);
    if (!json) return null;
    let obj;
    try {
      obj = JSON.parse(json);
    } catch {
      return null;
    }
    if (!obj || typeof obj.aksi !== 'string') return null;
    const meta = ACTIONS[obj.aksi];
    if (!meta) return null;
    return {
      aksi: obj.aksi,
      label: meta.label,
      risiko: obj.risiko || meta.risiko,
      ringkasan: typeof obj.ringkasan === 'string' ? obj.ringkasan : '',
      data: obj.data && typeof obj.data === 'object' ? obj.data : {},
      raw: json,
      hash: hash(json),
    };
  }

  // Gemini kadang merender fence sebagai teks biasa. Ambil dari ```gemini-pc ... ```
  function extractFromText(text) {
    const out = [];
    const re = /```(?:gemini-pc|json)?\s*\n([\s\S]*?)```/g;
    let m;
    while ((m = re.exec(text || ''))) {
      const parsed = parseBlock(m[1]);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  // FNV-1a 32-bit. Cukup untuk kunci dedupe, bukan kriptografi.
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function rules(lang = 'id') {
    const daftar = Object.entries(ACTIONS)
      .map(([k, v]) => `- ${k} (risiko ${v.risiko}): ${v.label}`)
      .join('\n');
    return `[Gemini on Duty - Aturan Komputer Windows]

Kamu terhubung ke PC Windows pengguna lewat ekstensi Gemini on Duty.
1. Jangan pernah mengarang isi file atau daftar folder. Selalu minta aksi.
2. Maksimal SATU aksi per balasan, lalu tunggu hasilnya.
3. Tulis satu kalimat singkat sebelum blok aksi.
4. Aksi yang tersedia:
${daftar}
5. Bentuk data tiap aksi:
   lihat_folder   -> {"lokasi":"desktop"}
   baca_file      -> {"lokasi":"documents\\catatan.txt"}
   tulis_file     -> {"lokasi":"desktop\\todo.txt","isi":"..."}
   buka_aplikasi  -> {"target":"notepad"}
   jalankan_perintah -> {"perintah":"Get-ChildItem C:\\\\Users","alasan":"..."}
6. Akhiri balasan dengan blok ini, tanpa teks sesudahnya:
\`\`\`gemini-pc
{"aksi":"lihat_folder","ringkasan":"Melihat isi Desktop","risiko":"rendah","data":{"lokasi":"desktop"}}
\`\`\`
7. Alias folder yang boleh dipakai: home, desktop, documents, downloads, pictures, music, videos.
8. Jika pengguna hanya mengobrol biasa, jawab normal tanpa blok gemini-pc.

Hasil aksi akan dikirim balik dengan awalan "HASIL <aksi>:". Jangan mengulang aksi yang sama kalau hasilnya sudah ada.`;
  }

  return { ACTIONS, parseBlock, extractFromText, hash, rules };
})();
