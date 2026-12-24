from .uang import format_rupiah


def cetak(faktur):
    isi = [f'{b["nama"]}: {format_rupiah(b["nilai"])}' for b in faktur["baris"]]
    if faktur["potongan"]:
        isi.append(f'Potongan: {format_rupiah(-faktur["potongan"])}')
    return "\n".join(isi + [f'PPN: {format_rupiah(faktur["ppn"])}', f'Total: {format_rupiah(faktur["total"])}'])
