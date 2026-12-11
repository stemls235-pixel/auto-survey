# Auto Survey Assistant 1.2.4 (Android / Vivaldi)

Ekstensi ini mengendalikan navigasi Google Forms dari data yang sudah diimpor ke Auto Survey PWA. Data customer dan foto dibaca dari IndexedDB lokal pada tab Auto Survey; ekstensi tidak mengirimkannya ke server eksternal milik Auto Survey.

## Persyaratan

- Android dengan Vivaldi 8.2 atau lebih baru.
- Google Form dapat dibuka dan akun Google sudah login di Vivaldi.
- Auto Survey PWA dibuka di Vivaldi, bukan Chrome Android.
- Excel harus memiliki sheet LINK GFORM dan arsip foto sudah diimpor ke Auto Survey.

## Instalasi di Vivaldi Android

1. Buka Auto Survey di Vivaldi: https://stemls235-pixel.github.io/auto-survey/
2. Impor Excel dan RAR seperti biasa.
3. Unduh ZIP ekstensi dari paket rilis Auto Survey dan ekstrak ke sebuah folder.
4. Di Vivaldi, buka menu Extensions lalu Manage Extensions.
5. Aktifkan Developer mode.
6. Pilih Load unpacked dan pilih folder extension yang sudah diekstrak.
7. Buka kembali tab Auto Survey.

## Menjalankan

1. Pastikan tab Auto Survey masih terbuka dan data Excel/RAR sudah dimuat.
2. Tekan ikon ekstensi Auto Survey di toolbar Vivaldi.
3. Tekan AMBIL DATA AUTO SURVEY.
4. Periksa jumlah customer dan foto yang terbaca.
5. Tekan MULAI OTOMATIS dan setujui konfirmasi.
6. Login ke akun Google di Vivaldi jika diminta.
7. Ekstensi akan menavigasi halaman yang sudah terisi, mencoba memasang foto berdasarkan label Foto Luar/Foto Dalam, dan mengirim hanya setelah semua pemeriksaan lolos.

## Pengaman

- Jawaban prefilled pada link Excel dipertahankan.
- Aturan khusus yang diketahui: customer 33309255, pertanyaan Sistem Jual yang kosong diisi Kelontong 80%; customer 33561237, pertanyaan freezer yang kosong diisi Tidak.
- Jika ada pertanyaan wajib lain yang kosong, label foto ambigu, upload gagal, atau halaman tidak dikenali, ekstensi berhenti dan menampilkan alasannya.
- Status Terkirim ditulis kembali ke database lokal Auto Survey setelah halaman konfirmasi Google terdeteksi.
- Jangan menjalankan antrean sebelum memeriksa data dan kecocokan foto. Uji satu customer terlebih dahulu.

## Batasan

Ekstensi menggunakan DOM Google Forms dan pemilih file Google yang dapat berubah sewaktu-waktu. Versi 1.0.9 membuka pemilih file secara otomatis, memverifikasi nama file pada kartu pertanyaan Google Form, menyediakan pemulihan pada tab yang sama, dan dapat membuka ulang customer aktif dari halaman pertama jika tab sebelumnya ditutup. Upload tetap bergantung pada apakah Vivaldi mengekspos input file dan Google menerima file yang dipasangkan oleh ekstensi. Jika browser tetap membatasi akses tersebut, ekstensi berhenti dan meminta pemeriksaan manual; status customer tidak akan ditandai terkirim tanpa halaman konfirmasi.


### Versi 1.1.0 — Uji customer terpilih
- Tombol **UJI CUSTOMER TERPILIH** menggunakan customer yang sedang dipilih pada aplikasi Auto Survey, bukan customer pending pertama.
- Setelah memilih toko pada aplikasi, tekan **AMBIL DATA AUTO SURVEY** di popup ekstensi agar kode customer pilihan tersinkron.
- Jika ada antrean lama yang dijeda, ekstensi meminta konfirmasi dua kali sebelum mengganti sementara antrean untuk pengujian. Antrean lama disimpan dan dipulihkan setelah customer uji berhasil dikirim.
- Customer berstatus **Terkirim** atau **Perlu dicek** tidak dijalankan sebagai uji otomatis.


### Versi 1.2.0 — Upload foto freezer dan chiller
- Mengenali pertanyaan upload **Freezer** dan **Chiller/Showcase Pribadi** sebagai kolom foto tambahan.
- Mengambil foto tambahan dari arsip RAR berdasarkan kode customer. Foto bertanda freezer/chiller diprioritaskan jika nama file memuat kategorinya; jika tidak, sistem menggunakan urutan foto tambahan untuk customer tersebut.
- Untuk satu kolom Freezer, sistem menyiapkan dua foto dalam satu unggahan multi-file. Jika Google Form menyediakan dua kartu upload Freezer terpisah, sistem memasang satu foto pada setiap kartu.
- Untuk Chiller/Showcase, sistem memasang satu foto tambahan.
- Sistem menunggu konfirmasi nama semua file dari Google Form sebelum melanjutkan ke halaman berikutnya. Jika jumlah foto tambahan kurang atau input file tidak mendukung jumlah yang diminta, proses dijeda dengan alasan yang jelas; tidak akan submit dengan foto yang kurang.


### Versi 1.2.1 — Prioritas nama foto tambahan
- Foto utama tetap mengikuti aturan sebelumnya: foto kode customer untuk luar/depan dan akhiran X untuk dalam.
- Foto Chiller/Showcase mencari file dengan akhiran C terlebih dahulu (contoh \`33276185C.jpg\`); jika tidak ada, gunakan foto akhiran X; jika tidak ada juga, gunakan foto berkode customer tanpa akhiran.
- Foto Freezer memakai urutan yang sama, tetapi akhiran kategori adalah F (contoh \`33276185F.jpg\`).
- Untuk Freezer yang meminta dua foto, sistem mengambil dua file berbeda berdasarkan urutan kandidat: file F terlebih dahulu, kemudian X, lalu file kode customer. Jika dua file berbeda tidak tersedia, proses tetap dijeda dan tidak mengirim formulir dengan foto yang kurang.
- Penamaan dengan pemisah seperti \`33276185_C.jpg\`, \`33276185-F.jpg\`, \`33276185F2.jpg\`, dan \`33276185_F_2.jpg\` juga dikenali.


### Versi 1.2.2 — Foto Freezer kedua dan konfirmasi upload
- Foto depan/dalam tetap mengikuti aturan sebelumnya.
- Foto Freezer pertama: akhiran `KODEF`, jika tidak ada gunakan `KODEX`, lalu foto berkode customer tanpa akhiran.
- Foto isi dalam Freezer kedua: prioritaskan `KODEFF`, lalu `KODEF`, kemudian `KODEX`, dan terakhir foto berkode customer tanpa akhiran.
- Jika hanya satu foto yang tersedia, foto yang sama boleh digunakan kembali agar pengisian Google Form tidak terhenti.
- Akhiran `FF` dikenali, termasuk bentuk `KODE_FF.jpg`, `KODE-FF.jpg`, dan `KODEFF2.jpg`.
- Perbaikan konfirmasi upload meneruskan indeks kartu pertanyaan dari frame pemilih file, agar nama file diperiksa pada kolom Freezer yang tepat.


### Versi 1.2.3 — Konfirmasi upload pada kartu foto yang sudah terisi
- Kartu pertanyaan foto tetap dikenali setelah Google Forms mengganti tombol **Tambahkan file** dengan nama file yang sudah dipilih.
- Indeks kartu upload Freezer/Chiller tetap stabil, sehingga pemeriksaan konfirmasi tidak berpindah ke kartu foto berikutnya yang masih kosong.


### Versi 1.2.4 — Mempertahankan identitas kartu upload antar-frame
- Pesan status upload dari frame pemilih file ke halaman Google Form utama kini membawa `key`, jumlah file, indeks foto tambahan, kategori, dan indeks kartu.
- Dua kartu Freezer yang berbeda tetap dikenali sebagai `freezer:0` dan `freezer:1`; pemeriksaan nama file tidak lagi mencari kartu dengan kunci umum yang salah.
- Aturan foto tetap: Freezer pertama F → X → kode customer; foto isi dalam FF → F → fallback foto pertama. Bila tidak ada file berbeda, fallback yang sama boleh digunakan kembali sesuai aturan.
