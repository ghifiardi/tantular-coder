from .persen import bagian


def bagi_potongan(potongan, nilai):
    total = sum(nilai)
    if not total:
        return [0] * len(nilai)
    hasil = [potongan * n // total for n in nilai]
    urutan = sorted(range(len(nilai)), key=lambda i: -(potongan * nilai[i] % total))
    for i in urutan[: potongan - sum(hasil)]:
        hasil[i] += 1
    return hasil


def hitung_faktur(barang, diskon=0, pajak=11):
    for nama, harga, jumlah in barang:
        if harga < 0 or jumlah < 1:
            raise ValueError(f"harga atau jumlah salah: {nama}")
    nilai = [harga * jumlah for _, harga, jumlah in barang]
    subtotal = sum(nilai)
    potongan = bagian(subtotal, diskon)
    ppn = bagian(subtotal - potongan, pajak)
    baris = [
        {"nama": nama, "nilai": n, "potongan": p}
        for (nama, _, _), n, p in zip(barang, nilai, bagi_potongan(potongan, nilai))
    ]
    return {"baris": baris, "subtotal": subtotal, "potongan": potongan, "ppn": ppn, "total": subtotal - potongan + ppn}
