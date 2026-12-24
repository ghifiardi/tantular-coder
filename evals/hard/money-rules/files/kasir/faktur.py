from .persen import bagian


def hitung_faktur(barang, diskon=0, pajak=11):
    baris = []
    ppn = 0
    for nama, harga, jumlah in barang:
        nilai = harga * jumlah
        potongan = bagian(nilai, diskon)
        ppn += bagian(nilai - potongan, pajak)
        baris.append({"nama": nama, "nilai": nilai, "potongan": potongan})
    subtotal = sum(b["nilai"] for b in baris)
    potongan = sum(b["potongan"] for b in baris)
    return {"baris": baris, "subtotal": subtotal, "potongan": potongan, "ppn": ppn, "total": subtotal - potongan + ppn}
