def bagi_cicilan(total, kali):
    if total < 0 or kali < 1:
        raise ValueError("total atau kali salah")
    dasar, sisa = divmod(total, kali)
    return [dasar + 1] * sisa + [dasar] * (kali - sisa)
