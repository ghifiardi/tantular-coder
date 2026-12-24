from fractions import Fraction

from .uang import bulatkan


def bagian(jumlah, persen):
    """Persen dari jumlah, dibulatkan ke rupiah."""
    persen = Fraction(str(persen))
    if not 0 <= persen <= 100:
        raise ValueError("persen harus antara 0 dan 100")
    return bulatkan(jumlah * persen / 100)
