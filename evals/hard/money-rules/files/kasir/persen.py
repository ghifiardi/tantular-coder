from .uang import bulatkan


def bagian(jumlah, persen):
    """Persen dari jumlah, dibulatkan ke rupiah."""
    return bulatkan(jumlah * float(persen) / 100)
