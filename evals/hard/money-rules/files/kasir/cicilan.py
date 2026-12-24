from .uang import bulatkan


def bagi_cicilan(total, kali):
    return [bulatkan(total / kali) for _ in range(kali)]
