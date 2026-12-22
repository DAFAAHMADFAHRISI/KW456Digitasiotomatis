# Laporan presisi digitasi bidang tanah

**Hasil utama:** aplikasi menghitung luas dan panjang dari koordinat ukur satu jaringan. Mengunci luas kini mengubah geometri ukur, termasuk batas bersama, tanpa menggeser garis di foto. Pembacaan ulang DXF memenuhi target selisih luas ≤0,001 m². **Prediksi dari satu luas acuan masih bergantung pada ketelitian gambar.** Belum tersedia pasangan foto surat dan CAD sumber terverifikasi untuk mengukur galat kasus asli K1/K2.

Pembanding kode: `15005ec`. Angka di tabel memakai titik desimal. Koordinat dan panjang ditampilkan sampai sembilan desimal untuk memudahkan pemeriksaan; perhitungan dan ekspor menggunakan nilai penuh. Panduan operasi: [Penjelasan.md](Penjelasan.md#2-alur-kerja-aplikasi-3-langkah).

| Yang diukur | Hasil pengujian | Arti hasil |
|---|---:|---|
| Prediksi, 92 target raster sintetis tanpa perspektif | 92 ≤0.1 m²; 30 ≤0.01 m²; maksimum 0.099531641 m² | Hanya luas bidang acuan dipakai. Beberapa gambar memakai geometri yang sama dengan variasi tinta/derau. |
| Prediksi, dua bidang sintetis dengan rasio luas terdistorsi (A) | Galat K2 **11.082261686 m²** | Skala global mempertahankan rasio luas sumber. |
| Rekonstruksi, dua luas diketahui (B) | Residual luas maksimum **1.542446 × 10⁻¹⁰ m²** | Kedua luas dipakai sebagai syarat. Panjang masih estimasi. |
| Rekonstruksi, luas dan panjang kompatibel (C) | Residual maksimum **3.623200 × 10⁻⁹ m²** dan **9.320011 × 10⁻¹⁰ m** | Memenuhi syarat yang dimasukkan. Ini bukan galat terhadap survei independen. |
| DXF dibaca ulang (E) | Selisih maksimum **2.842171 × 10⁻¹⁴ m²** dan **3.552714 × 10⁻¹⁵ m** | Dibandingkan dengan koordinat ukur sebelum ekspor. |

## 1. Mengapa hasil lama bisa berbeda dari CAD?

1. **Rumus akar skala sudah benar di `15005ec`.** `App.tsx` menghitung `luas poligon piksel × faktor luas`. Kunci melindungi nilai tersimpan. Belum ada persamaan yang menggerakkan simpul agar luas geometri bidang kedua memenuhi kuncinya. Jalur ekspor juga membangun ulang poligon langsung dari piksel dan satu skala.
2. **Rasio luas dan bentuk dari raster bisa salah walaupun konversi satuannya benar.** Kontur bagian dalam, tepi tinta yang buram, pengambilan sampel pada resolusi kerja, simpang T dan penyederhanaan sudut memengaruhi posisi garis. Pergeseran batas bersama sekaligus mengubah luas pembilang dan penyebut pada prediksi tetangga.
3. **Luas tidak menentukan semua dimensi.** Dua luas yang tepat masih mengizinkan banyak kombinasi panjang dan sudut. Pada B, K2-S1 menjadi 6.951494648 m, berbeda **−0.638505352 m** terhadap contoh 7.59 m. Ini demonstrasi pada gambar buatan, bukan penetapan penyebab selisih 67 cm pada dokumen asli.
4. **Penempatan koordinat dan penetapan CRS adalah dua hal berbeda.** Memberi angka X/Y pada satu titik hanya menetapkan posisi. CRS absolut kini memerlukan sedikitnya dua titik kontrol berbeda dan konfirmasi zona serta orientasi.

### Kelayakan angka contoh 98 m²

Urutan pengujian: K1 = `[6.92, 14.15, 6.90, 14.20]` m, K2 = `[7.59, 14.48, 7.54, 14.15]` m. K1-S2 dan K2-S4 adalah satu batas. Angka contoh belum dibuktikan sebagai ukuran lapangan; pengujian berikut memeriksa konsekuensi **jika semua angka dianggap eksak**.

Untuk segi empat bersisi lurus, dengan `s = (a+b+c+d)/2`, luas maksimum adalah `√((s−a)(s−b)(s−c)(s−d))`. Kesamaan tercapai untuk segi empat siklik. K1 memiliki `s = 21.085 m` dan luas maksimum **97.94858456953004 m²**; K2 maksimum **108.26704834436005 m²**. Maka K1 kurang sedikitnya **0.05141543046996 m²** dari 98 m². Selisih ini di bawah 0.1 m², tetapi dua syarat eksak tetap bertentangan. Aplikasi melaporkan konflik dan menahan ekspor. Bila panjang merupakan angka tampilan yang dibulatkan, periksa koordinat/panjang penuh dari sumber sebelum memverifikasinya.

## 2. Perhitungan dan batas bersama

**Kalibrasi.** Untuk luas acuan `A` dan luas piksel acuan `P`, `areaScaleFactor = A/P` (m²/px²) dan `linearScaleFactor = √areaScaleFactor` (m/px). Koordinat awal setiap simpul adalah `bᵢ = linearScaleFactor · R · (xᵢ−x₀, y₀−yᵢ)`. Semua bidang memakai titik asal dan rotasi yang sama. `R` identitas bila arah belum ditentukan oleh kontrol. Koordinat penempatan ditambahkan sekali, setelah hitungan lokal. Setiap perubahan mengambil ulang piksel editor, bukan hasil rekonstruksi sebelumnya.

Luas acuan dan luas resmi terkunci masuk sebagai persamaan. Luas lain yang disimpan tanpa kunci hanya pembanding. Bila acuan dihapus sedangkan bidang lain masih ada, skala terakhir dipertahankan hingga dilepas/diganti. Tanpa acuan atau skala tersimpan, prioritas inisialisasi: skala manual, kontrol, panjang unik terverifikasi (`Σ panjang_px · panjang_m / Σ panjang_px²`), faktor luas kuadrat terkecil dari kunci (`Σ PᵢAᵢ / Σ Pᵢ²`), lalu 0.25 m/px berstatus belum dikalibrasi.

**Topologi.** `pixel_points` menyimpan garis pada foto. Satu simpul ukur dipakai oleh semua bidang yang bertemu di titik yang sama. `nodes` memuat urutan simpul, `starts` memetakan tiap sisi editor ke satu atau beberapa ruas ukur. Titik simpang T harus tetap segaris dan berurutan. Menggeser batas di editor turut menggerakkan simpul terkait; perubahan kalibrasi hanya memengaruhi geometri ukur. Validasi menolak pembalikan, perpotongan diri, kontak baru, tumpang tindih dan simpang yang terlepas.

**Penyesuaian.** Untuk simpul ukur `qᵢ`, perpindahan `dᵢ = qᵢ − bᵢ`, ruas berarah `(i,j)` dan bobot dukungan gambar `w_f`, sasaran lunak yang diminimalkan per jaringan adalah:

```text
Σ_bidang f  w_f / Σ_ruas f ‖bⱼ−bᵢ‖²  ·  (Σ_simpul f ‖dᵢ‖² + Σ_ruas f ‖dⱼ−dᵢ‖²)
```

Suku pertama membatasi pergeseran; suku kedua membatasi perubahan vektor sisi, sehingga arah dan proporsi dipertahankan sejauh sesuai dengan pengamatan. Syarat keras meliputi luas, panjang, titik kontrol, kunci koordinat, sudut dalam terukur, kesamaan luas/panjang yang diminta dan kelurusan simpang. Tidak ada asumsi otomatis tentang bidang sama besar atau sudut siku-siku.

Penyelesaian memakai SQP dengan turunan analitik, normalisasi baris, transformasi Cholesky dan proyeksi SVD terpotong. Untuk banyak persamaan independen, jalur Cholesky pada sistem dual diterima hanya setelah residualnya diperiksa. Langkah diperkecil jika terjadi pembalikan atau galat membesar; tersedia langkah pemulihan kelayakan. Komponen yang benar-benar terpisah diselesaikan sendiri. Ini optimasi lokal, sehingga suatu konflik konvergensi perlu diperiksa, sedangkan batas luas maksimum di atas adalah bukti ketidaklayakan.

Geometri memakai bilangan 64-bit, luas bertanda dengan titik asal lokal dan penjumlahan terkompensasi (`math.fsum` di Python). Toleransi residual **numerik**: 10⁻⁸ m², 10⁻⁹ m dan 10⁻⁸°. Tidak ada pembulatan antara deteksi koordinat, pemecahan jaringan dan penulisan koordinat DXF/GeoJSON.

## 3. Uji A–D: koordinat, panjang dan residual

Gambar uji sengaja terdistorsi. K1: `[(0,0),(69,0),(69,142),(0,142)]`, luas 9798 px². K2: `[(69,0),(145,0),(145,145),(69,142)]`, luas 10906 px². Asal `(0,0)`, sumbu Y ukur ke atas. Baris **Awal** adalah kondisi sebelum kalibrasi. Pada piksel yang sama, algoritme skala tunggal lama setelah kalibrasi K1 memberi rasio seperti A, termasuk jika nilai K2 disimpan.

| Uji | Masukan | m²/px² | m/px | Luas geometri K1 (m²) | Luas geometri K2 (m²) | Iterasi |
|---|---|---:|---:|---:|---:|---:|
| Awal | Bawaan | 0.0625 | 0.25 | 612.375 | 681.625 | 0 |
| A | K1 = 98 saja | 0.010002041232904674 | 0.10001020564374755 | 97.99999999999999 | 109.08226168605837 | 0 |
| B | K1 = 98, K2 dikunci 98 | sama dengan A | sama dengan A | 97.99999999997729 | 97.99999999984576 | 4 |
| C | B + panjang kompatibel | sama dengan A | sama dengan A | 97.9999999963768 | 98.00000000050312 | 12 |
| C_partial | B + panjang contoh kecuali K1-S3 | sama dengan A | sama dengan A | 97.99999999912276 | 98.00000000014646 | 6 |
| D | K1 diganti 147, K2 bebas | 0.015003061849357012 | 0.12248698644899797 | 147 | 163.62339252908757 | 0 |

- **A — prediksi:** `98 × 10906 / 9798 = 109.08226168605837`. Dibandingkan dengan 98 sesudah perhitungan, galat +11.082261686 m² (+11.30843%). Menyimpan K2 tanpa menguncinya menghasilkan solusi identik.
- **B — rekonstruksi luas:** residual K1/K2 `−2.270895e−11 / −1.542446e−10 m²`. Perpindahan maksimum terhadap A masing-masing 0.198722166 dan 0.505235485 m. Kedua poligon sungguh berubah.
- **C — rekonstruksi dimensi:** data sintetis yang kompatibel adalah K1 `[7,14,7,14]`, K2 `[8,√200,6,14]` m. Residual luas `−3.623200e−9 / +5.031211e−10 m²`; maksimum absolut sisi `9.320011e−10 m`. Perpindahan maksimum 0.566650092 dan 1.176625964 m. Luas sama, bentuk dan dimensi berbeda.
- **C_partial — sensitivitas:** dalam uji terpisah, K1-S3 sengaja tidak dimasukkan. Estimasi **6.907729781 m** berselisih +0.007729781 m terhadap 6.90 m. Residual maksimum sisi yang benar-benar dimasukkan `2.013545e−10 m`; residual luas `−8.772361e−10 / +1.464571e−10 m²`. Perpindahan maksimum 0.972488047 dan 2.115338742 m. Perubahan sebesar ini perlu dinilai terhadap bentuk asli. Aplikasi tidak membuang pengamatan secara otomatis.
- **D — propagasi:** dari A, seluruh panjang dan koordinat lokal dikalikan `√1.5` dan luas dikalikan `1.5`. Mengembalikan 98 mereproduksi A persis. Varian K1 = 147 dengan K2 tetap terkunci mempertahankan K2 = 98 dan kedua ujung batas yang sama.

### Panjang tiap sisi (m)

S1 = T1→T2, S2 = T2→T3, S3 = T3→T4, S4 = T4→T1. Dalam seluruh kasus K1-S2 sama dengan K2-S4 dengan arah berlawanan.

| Uji | Bidang | S1 | S2 | S3 | S4 |
|---|---|---:|---:|---:|---:|
| Awal | K1 | 17.250000000 | 35.500000000 | 17.250000000 | 35.500000000 |
| Awal | K2 | 19.000000000 | 36.250000000 | 19.014796870 | 35.500000000 |
| A | K1 | 6.900704189 | 14.201449201 | 6.900704189 | 14.201449201 |
| A | K2 | 7.600775629 | 14.501479818 | 7.606694981 | 14.201449201 |
| B | K1 | 6.960318282 | 14.013277637 | 6.963227337 | 14.141668328 |
| B | K2 | 6.951494648 | 14.177449132 | 6.958118612 | 14.013277637 |
| C | K1 | 7.000000001 | 14.000000000 | 7.000000001 | 14.000000000 |
| C | K2 | 8.000000000 | 14.142135624 | 6.000000000 | 14.000000000 |
| C_partial | K1 | 6.920000000 | 14.150000000 | 6.907729781 | 14.200000000 |
| C_partial | K2 | 7.590000000 | 14.480000000 | 7.540000000 | 14.150000000 |
| D | K1 | 8.451602065 | 17.393152076 | 8.451602065 | 17.393152076 |
| D | K2 | 9.309010970 | 17.760613035 | 9.316260666 | 17.393152076 |

### Koordinat ukur lokal (X,Y), meter

Nomor keenam simpul mengikuti `benchmark.json`: **K1 = [0,1,2,3]** dan **K2 = [1,4,5,2]**. Simpul 1 dan 2 dipakai oleh kedua bidang. Titik asal sistem koordinat tidak mengunci simpul 0 kecuali ada kunci titik atau kontrol.

| Uji | 0 | 1 | 2 |
|---|---|---|---|
| Awal | (0, 0) | (17.25, 0) | (17.25, −35.5) |
| A | (0, 0) | (6.900704189, 0) | (6.900704189, −14.201449201) |
| B | (0.111804843, −0.029851829) | (7.071827352, −0.094017671) | (7.075705454, −14.107294771) |
| C | (−0.209578361, −0.196666839) | (6.784216850, 0.098000015) | (7.373810505, −13.889579451) |
| C_partial | (−0.292045283, 0.372060339) | (6.619719261, 0.709567222) | (7.472360479, −13.414720475) |
| D | (0, 0) | (8.451602065, 0) | (8.451602065, −17.393152076) |

| Uji | 3 | 4 | 5 |
|---|---|---|---|
| Awal | (0, −35.5) | (36.25, 0) | (36.25, −36.25) |
| A | (0, −14.201449201) | (14.501479818, 0) | (14.501479818, −14.501479818) |
| B | (0.112774314, −14.171520123) | (14.022987637, −0.162197806) | (14.029943578, −14.339645232) |
| C | (0.380015293, −14.184246306) | (14.758521679, −0.542673451) | (13.330101847, −14.612485702) |
| C_partial | (0.575462818, −13.801415936) | (13.722272249, −1.966594406) | (14.382529782, −16.431533396) |
| D | (0, −17.393152076) | (17.760613035, 0) | (17.760613035, −17.760613035) |

## 4. Uji E: berkas ekspor dibaca ulang

DXF browser dan FastAPI dibaca dari berkas, bukan dari teks luas pada gambar. Diperiksa `$INSUNITS = 6`, `LWPOLYLINE` tertutup tanpa busur atau duplikasi titik penutup, layer biru `PARCEL_K…`, koordinat, semua panjang termasuk sisi terakhir, luas dan anotasi `PARCEL_INFO`. Perpotongan K1 dan K2 pada keenam kasus adalah satu `LineString` dengan luas nol dan panjang sesuai kolom K1-S2. Pengujian ini memakai pembaca TypeScript dan `ezdxf`/Shapely, bukan AutoCAD desktop.

| Uji | Δ luas maks. baca ulang JS (m²) | Δ luas maks. Shapely atas DXF browser (m²) | Δ sisi maks. Python (m) |
|---|---:|---:|---:|
| Awal | 0 | 0 | 3.553e−15 |
| A | 1.421e−14 | 0 | 0 |
| B | 0 | 0 | 1.776e−15 |
| C | 2.842e−14 | 0 | 1.776e−15 |
| C_partial | 2.842e−14 | 1.421e−14 | 1.776e−15 |
| D | 2.842e−14 | 0 | 0 |

GeoJSON dan DXF memakai koordinat ukur yang sama, termasuk saat hanya satu bidang diunduh. `luas_m2` dihitung dari geometri, `luas_resmi_m2` memuat nilai tersimpan bila tersedia, `metode` dan `referensi` menyatakan asal pengukuran. GeoJSON lokal menggunakan meter planar dan `crs: null`. Pada kasus kontrol terverifikasi, EPSG:23836 dan titik `(410014, 9200007)` terbaca kembali. Penempatan satu titik `(409987.125, 9200123.5)` tetap `local_placed` tanpa EPSG.

Pembacaan GeoPackage dan Shapefile dari FastAPI mengonfirmasi geometri C. Input uji dengan luas, sisi, simpul, kelurusan, faktor skala atau kontrol yang tidak konsisten ditolak dengan HTTP 422. Pada ekspor produksi Chrome dengan raster yang sama, objek `features` GeoJSON browser dan FastAPI identik. Untuk ketiga bidang gambar besar, koordinat DXF kedua jalur sama persis dengan koordinat ukur dan GeoJSON, serta selisih luas dan sisi yang dibaca Python nol.

## 5. Prediksi dari gambar tanpa melihat luas target

Deteksi mencari kontur pada raster kerja lalu mengestimasi pusat goresan pada piksel asli. Perbaikan mencakup penutupan siklus kontur pada puncak diagonal, profil kedua tepi garis, koreksi gradien kertas, penolakan derau, penggabungan titik berlebih berdasarkan dukungan garis, dan rekonsiliasi batas bersama. Dua garis paralel yang terpisah tetap dibedakan. Tinta abu-abu 224 pada kertas 230 sempat kehilangan seluruh profil lemah karena `230` terhitung `229.99999999999997`. Menjumlahkan `299R + 587G + 114B` sebelum membagi 1000 mempertahankan kontras tepat 6 tanpa menurunkan ambang.

### Raster sintetis Node

Setiap gambar memasok satu luas acuan; bidang lain dicocokkan dengan poligon pembanding melalui rasio luas irisan terhadap gabungan >0.75. MAE adalah rata-rata galat absolut; RMSE akar rata-rata kuadrat galat. Bidang yang tidak terdeteksi dilaporkan terpisah, tidak dihitung sebagai galat nol.

| Kumpulan | Versi | Terukur / target | ≤0.1 m² | ≤0.01 m² | MAE (m²) | RMSE (m²) | Maks. (m²) |
|---|---|---:|---:|---:|---:|---:|---:|
| Variasi bentuk, tinta dan resolusi | `15005ec` | 55/56 | 35 | 25 | 0.212303 | 0.405295 | 1.346727 |
| Sama | Baru | 56/56 | 56 | 28 | 0.027639 | 0.042496 | 0.099532 |
| 12 realisasi derau × 3 target | `15005ec` | 36/36 | 1 | 0 | 5.206132 | 13.177155 | 51.426857 |
| Sama | Baru | 36/36 | 36 | 2 | 0.031999 | 0.037330 | 0.089880 |
| Gabungan | `15005ec` | 91/92 | 36 | 25 | 2.187884 | 8.294034 | 51.426857 |
| Gabungan | Baru | 92/92 | 92 | 30 | 0.029345 | 0.040553 | 0.099532 |

Pada **91 target yang terukur di kedua versi**, MAE turun dari 2.187884 menjadi 0.029052 m². Satu target yang sebelumnya hilang ada pada `validation-yellow`. Galat maksimum gambar besar 1920×1440 turun dari 0.095107968 menjadi 0.007579180 m²; simpangan sudut maksimum 0.001844 px. Gambar mencakup segitiga, segi empat, segi lima, sudut miring, bayangan, kabur, tinta tipis, tinta kuning dan teks. Derau menggunakan seed `17,41,83,157,311,617` serta `991,1543,2221,3079,4999,6997`. Seed 2221 dan 3079 ikut mengungkap titik palsu yang kemudian diperbaiki. Ini kumpulan regresi, bukan validasi buta atas 92 survei.

### Uji terpisah: Chrome produksi dan FastAPI

Kasus berikut **di luar 92 target**. Gambar dibuat dengan Canvas, lalu diunggah melalui aplikasi. Dua konfigurasi Chrome menghasilkan piksel antialias yang berbeda meski perintah gambarnya sama. Kolom sisi membandingkan panjang estimasi terhadap vektor pembuat gambar, tanpa memasukkan panjang ke aplikasi.

| Target | Rasterisasi Chrome | Luas pembanding (m²) | Prediksi (m²) | Galat luas (m²) | Galat sisi terbesar (m) |
|---|---|---:|---:|---:|---:|
| Segitiga 600×380 | Bawaan | 668.700000 | 668.704037 | 0.004037 | 0.004514 |
| Segitiga 600×380 | `--disable-gpu` | 668.700000 | 669.132047 | **0.432047** | **0.023536** |
| Segitiga 2400×1520 | Bawaan | 697.677000 | 697.701290 | 0.024290 | 0.000955 |
| Segitiga 2400×1520 | `--disable-gpu` | 697.677000 | 697.686102 | 0.009102 | 0.001538 |
| Cekung, satu klik, 7 sudut | Bawaan | 2092.257836 | 2092.243275 | 0.014562 | **0.022582** |
| Cekung, satu klik, 7 sudut | `--disable-gpu` | 2092.257836 | 2092.339905 | 0.082069 | **0.015349** |
| Tetangga K2, PNG tersimpan, K1 = 98 | `--disable-gpu` | 86.240000 | 86.238524 | 0.001476 | 0.000199 |

- **Segitiga kecil:** K1 = 1200 m² / 12000 px². Luas ideal K3 = 6687 px²; pada rendering perangkat lunak terbaca 6691.320468 px². Di 88% bagian tengah tiap sisi, momen tinta terhadap garis vektor memberi pergeseran normal sekitar +0.0292, −0.0347, −0.0234 px. Perkiraan orde pertama `−Σ panjang_px × pergeseran_px × 0.1` memberi **+0.406 m²** dari piksel sumber saja. Rendering bawaan menunjukkan momen mendekati nol. Tidak ada dasar untuk menetapkan koreksi tetap terhadap foto lain.
- **Gambar besar:** K1 = 1252 m² / 192000 px²; raster kerja 1513×958 dan pemodelan garis dari piksel asli 2400×1520. K2 otomatis 1136.1900000000007 m², hasil klik manual 1136.1897536703977 m². Saat luas piksel K1 diubah ke 96000 px², K2 menjadi 2272.380000000001 m². Undo memulihkan skala dan koordinat sebelumnya.
- **Cekung:** sebelum perbaikan luminans, galat bawaan/perangkat lunak 0.106987/0.118747 m². Kedua hasil akhir memenuhi 0.1 m², tetapi beberapa panjang estimasi meleset lebih dari 1 cm. Tiga uji satu klik di Node memberi galat 0.001120, 0.008059, 0.006861 m².
- **PNG dua bidang bersebelahan:** luas asli buatan 14000 dan 12320 px². Deteksi membaca 14000.079106 dan 12319.858782 px². Hanya K1 = 98 m² diisikan; K2 = 86.24 m² dibandingkan setelah ekspor. Browser dan FastAPI memberi 86.23852418893641 m². Pada eksperimen rekonstruksi terpisah menggunakan foto yang sama, K2 sengaja dikunci ke 98 dan batas bersama ke 14.15 m. Hasil 97.99999999999525 / 98 m² dan 14.15 m menunjukkan efek referensi, bukan prediksi K2.

### Batas fisik dan perspektif

Pada acuan 120×100 px = 1252 m², target 105×100 px, pergeseran 0.05 px pada satu sisi luar mengubah prediksi 0.521667 m²; pada satu sudut 0.260833 m²; pada batas bersama 0.977718 m². Menghapus satu tekukan 0.04 px dalam uji penyederhanaan mengubah luas 0.219100 m². Pembanding terpisah: transformasi koordinat 8.55 × 10⁻¹⁰ m² dan serialisasi JSON 0 m². Efek ini tidak dijumlahkan.

Untuk uji perspektif `x′ = x/(1+0.00065x)`, `y′ = y/(1+0.00065x)`, kesalahan dua bidang yang disisihkan adalah 44.2893 dan 380.1005 m² dengan satu acuan; 294.7446 dan 148.0837 m² dengan satu faktor kuadrat terkecil dari dua acuan. Bahkan invers homografi yang diketahui dari pembuat gambar menyisakan 0.1416 dan 0.1621 m². Invers tersebut hanya dipakai sebagai diagnosis. Satu skala global tidak dapat menghapus distorsi perspektif yang berubah menurut lokasi.

## 6. Implementasi dan verifikasi alur

| Bagian | Berkas |
|---|---|
| Skala, jaringan dan geometri stabil | `frontend/src/utils/{measurements,measurementTopology,networkAdjustment,digitizingGeometry,geospatialCalc}.ts`, `frontend/package.json`, `frontend/package-lock.json` |
| Foto, kontur dan snapping | `frontend/src/utils/{autoParcelGeometry,strokeProfile,photoEnhancement,parcelMasks,clientVision,polygonSnapping}.ts` |
| Aplikasi, proyek, editor dan tabel | `frontend/src/App.tsx`, `components/{MeasurementPanel,InteractivePolygonOverlay,DigitizationPreview}.tsx`, `hooks/usePhotoConversion.ts`, `utils/digitizationProject.ts`, `types/geospatial.ts`, `index.css` di bawah `frontend/src/` |
| Ekspor browser dan server | `frontend/src/utils/{browserExport,clientCad,clientGeo,parcelDxf}.ts`, `main.py`, `services/cad_export_service.py` |
| Pengujian dan dokumentasi | `frontend/tests/{measurements.test,photoConversion.test,photoWorkflow.browser}.mjs`, `tests/verify_measurement_exports.py`, `Penjelasan.md`, laporan ini |

- **Lulus:** 12 uji numerik/jaringan, 31 uji raster, kompilasi Python, build TypeScript/Vite, verifikasi berkas/API Python dan tiga alur Chrome produksi (browser bawaan, browser perangkat lunak, FastAPI perangkat lunak). `/health` mengembalikan 200. Build memunculkan peringatan `eval` dari dependensi `file-type`. Uji segitiga kecil mencatat galat secara diagnostik; kelulusan alur bukan pernyataan semua prediksi memenuhi ambang.
- **Jaringan:** segitiga, bidang cekung, sudut, kesamaan eksplisit, kunci titik, kontrol berkoordinat besar, simpang T bertingkat dalam dua urutan, poligon terbalik/beririsan dan kisi 100 bidang. Pengukuran waktu terpisah pada mesin uji untuk 24/100/200/400 bidang terkunci sekitar 32/78/236/1141 ms, tiga iterasi. Kasus 400 sebelumnya sekitar 9052 ms saat seluruh proyeksi menggunakan SVD.
- **Editor:** unggah, pembatalan, coba ulang, peningkatan otomatis, pemulihan satu klik, seret titik/sisi bersama, hapus, penggunaan ulang ID, reset, kunci independen dan Undo/Redo. Batas yang sudah 14.15 m lalu diberi 14.25 m dari sisi tetangga memicu konflik dan menonaktifkan unduhan. Uji kunci lain mengubah prediksi 1089 m² menjadi geometri 1095.1234000036648 m² untuk luas resmi 1095.1234 m².
- **Proyek:** koordinat garis foto tetap identik sesudah rekonstruksi. Nilai luas pada salinan audit `.digitasi.zip` sengaja diganti menjadi 123456; pembukaan ulang menghitung dari piksel dan referensi, tanpa deteksi ulang, dan menghasilkan fitur GeoJSON identik. Gambar diagnostik lokal `tests/debug_after/01_original.png` menghasilkan empat poligon dengan 4, 4, 4, 6 titik; tidak ada kebenaran luas independen untuk gambar tersebut.

## 7. Reproduksi pengujian

PowerShell dari akar proyek. Lingkungan uji: Windows, Node 26.14, Python 3.10, `ezdxf` 1.4.5, Shapely 2.1.2, GeoPandas 1.1.4. `httpx` dipakai oleh `TestClient`. Jalur artefak dibuat unik agar tidak menimpa pengujian lama.

```powershell
python -m pip install -r requirements.txt httpx
python -m compileall -q main.py services
npm --prefix frontend ci
npm --prefix frontend run build
$bench = Join-Path $env:TEMP ("digitasi-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $bench
$env:DIGITASI_BENCH_DIR = $bench
node --test frontend/tests/measurements.test.mjs
python tests/verify_measurement_exports.py $bench

git archive --format=zip --output="$bench\baseline.zip" 15005ec frontend
Expand-Archive "$bench\baseline.zip" "$bench\baseline"
$env:PHOTO_BASELINE_DIR = "$bench\baseline\frontend"
$env:PHOTO_TEST_METRICS = '1'
node --test --test-reporter=spec frontend/tests/photoConversion.test.mjs | Tee-Object "$bench\raster.txt"
```

`benchmark.json` berisi koordinat awal dan hasil, semua panjang, residual, metode, sumber dan galat baca ulang. Uji menulis pasangan `.json`/`.dxf` untuk `before`, `A`, `B`, `C`, `C_partial`, `D`. Untuk menghitung agregat raster, gunakan setiap `errors[].absolute` sekali: `area` vs `baseline` pada gambar beranotasi, `after` vs `previous` pada gambar besar, `after` vs `before` pada kasus lain yang memiliki daftar `errors`. Jangan masukkan luas acuan, diagnostik perspektif atau rekonstruksi ke agregat ini.

Untuk Chrome, jalankan `npm --prefix frontend run preview` di terminal lain. Jalankan Chrome dengan profil uji baru dan `--remote-debugging-port=9331`; tambahkan `--disable-gpu` untuk varian perangkat lunak. Dari terminal yang memiliki `$bench`:

```powershell
$env:CHROME_DEBUG_URL = 'http://127.0.0.1:9331'
$env:DIGITASI_TEST_URL = 'http://127.0.0.1:5173'
$env:DIGITASI_TRACE_DIR = "$bench\chrome"
New-Item -ItemType Directory -Path $env:DIGITASI_TRACE_DIR
node frontend/tests/photoWorkflow.browser.mjs
```

Untuk jalur FastAPI, jalankan `python -m uvicorn main:app --host 127.0.0.1 --port 8501` pada salinan uji, arahkan `DIGITASI_TEST_URL` ke `http://127.0.0.1:8501`, set `$env:DIGITASI_TEST_BACKEND = '1'`, dan pilih direktori jejak baru. Server menyalin hasil ke `output/`.

**Pemeriksaan dokumen asli:** cocokkan foto sumber dan polyline CAD independen, satuan, ID bidang, titik awal dan arah. Gunakan `python tests/diagnose_calibration.py --cad "lokasi\acuan.dxf"` untuk membaca geometri CAD. Untuk memeriksa nomor bidang, set `DIGITASI_TEST_RASTER` ke foto dan `DIGITASI_OVERLAY_PATH` ke tujuan HTML. Untuk uji A, set `DIGITASI_CAD_PHOTO`, `DIGITASI_CAD_REFERENCE_ID`, `DIGITASI_CAD_TARGET_ID` (angka tanpa K), `DIGITASI_CAD_REFERENCE_M2` dan `DIGITASI_CAD_TARGET_M2`, lalu jalankan skrip Chrome. Nilai target hanya dibaca setelah ekspor. Bandingkan hasil prediksi itu dahulu sebelum mengunci luas atau mengimpor sisi untuk uji rekonstruksi.
