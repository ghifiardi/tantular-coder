"""Turns a formula into nested tuples."""
import re

TOKEN = re.compile(r"\s*(?:(\d+(?:\.\d+)?)|([A-Z]+[0-9]+)|(.))")


def parse(text):
    tokens = []
    for number, cell, sign in TOKEN.findall(text):
        if number:
            tokens.append(("number", float(number) if "." in number else int(number)))
        elif cell:
            tokens.append(("cell", cell))
        else:
            tokens.append(("sign", sign))
    tokens.append(("end", None))
    pos = 0

    def take():
        nonlocal pos
        pos += 1
        return tokens[pos - 1]

    def primary():
        kind, value = take()
        if kind in ("number", "cell"):
            return (kind, value)
        node = add()
        take()
        return node

    def multiply():
        node = primary()
        while tokens[pos] in (("sign", "*"), ("sign", "/")):
            node = ("op", take()[1], node, primary())
        return node

    def add():
        node = multiply()
        while tokens[pos] in (("sign", "+"), ("sign", "-")):
            node = ("op", take()[1], node, multiply())
        return node

    return add()
