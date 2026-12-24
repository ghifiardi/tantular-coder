from math import floor


def bulatkan(jumlah):
    """Ke rupiah terdekat, tepat setengah ke atas. jumlah: int atau Fraction."""
    return floor(jumlah * 2 + 1) // 2


def format_rupiah(jumlah):
    return ("-" if jumlah < 0 else "") + "Rp" + f"{abs(jumlah):,}".replace(",", ".")
