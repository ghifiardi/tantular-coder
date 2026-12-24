# Aturan uang

- Semua jumlah uang adalah bilangan bulat rupiah (`int`), berapa pun besarnya. Hasil hitungan juga selalu `int`.
- Persen diberikan sebagai `int` atau teks, misalnya `11` atau `"2.5"`, dan harus antara 0 dan 100.
- Pembulatan ke rupiah terdekat. Tepat setengah dibulatkan ke atas: 0,5 menjadi 1 dan 2,5 menjadi 3.

## Faktur: `hitung_faktur(barang, diskon=0, pajak=11)`

`barang` adalah daftar `(nama, harga, jumlah)`. Hasilnya sebuah dict:

- `subtotal`: jumlah semua harga x jumlah.
- `potongan`: diskon dari subtotal, dibulatkan sekali.
- `baris`: daftar dict `nama`, `nilai` (harga x jumlah) dan `potongan`. Potongan faktur dibagi ke baris-baris sebanding
  dengan nilainya. Mula-mula setiap baris mendapat bagiannya yang dibulatkan ke bawah. Sisa rupiahnya dibagikan satu per
  satu kepada baris dengan pecahan terbesar; jika sama besar, baris yang lebih atas didahulukan. Jadi jumlah potongan
  semua baris selalu sama persis dengan potongan faktur.
- `ppn`: pajak dari (subtotal - potongan), dibulatkan sekali untuk seluruh faktur, bukan per baris.
- `total`: subtotal - potongan + ppn.

## Cicilan: `bagi_cicilan(total, kali)`

Daftar berisi `kali` jumlah yang bila dijumlahkan sama persis dengan `total`. Selisih antara cicilan paling banyak satu
rupiah, dan yang lebih besar didahulukan.

## Tampilan: `format_rupiah(jumlah)`

`Rp1.234.567`, dan untuk jumlah negatif `-Rp5.000`.

## Kesalahan

`ValueError` untuk harga negatif, jumlah barang di bawah 1, persen di luar 0 sampai 100, total cicilan negatif, atau
`kali` di bawah 1. Faktur tanpa barang boleh: semuanya 0.
