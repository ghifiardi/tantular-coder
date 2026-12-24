def bulatkan(jumlah):
    return int(round(jumlah))


def format_rupiah(jumlah):
    return "Rp" + f"{jumlah:,.0f}".replace(",", ".")
