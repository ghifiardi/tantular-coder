"""Turns a formula into nested tuples. A formula that cannot be read raises ValueError."""
import re

TOKEN = re.compile(r"\s*(?:(\d+(?:\.\d+)?)|([A-Za-z]+[0-9]+)|([A-Za-z]+)|(<>|<=|>=|[-+*/^=<>(),:]))")
FUNCTIONS = ("SUM", "MIN", "MAX", "COUNT")
COMPARE = ("=", "<>", "<", "<=", ">", ">=")


def tokenize(text):
    text = text.rstrip()
    tokens, at = [], 0
    while at < len(text):
        match = TOKEN.match(text, at)
        if not match:
            raise ValueError(f"cannot read {text[at:]!r}")
        at = match.end()
        number, cell, name, sign = match.groups()
        if number:
            tokens.append(("number", float(number) if "." in number else int(number)))
        elif cell:
            tokens.append(("cell", cell.upper()))
        elif name:
            tokens.append(("name", name.upper()))
        else:
            tokens.append(("sign", sign))
    return tokens + [("end", None)]


def parse(text):
    tokens = tokenize(text)
    pos = 0

    def take():
        nonlocal pos
        pos += 1
        return tokens[pos - 1]

    def sign(*signs):
        kind, value = tokens[pos]
        return take()[1] if kind == "sign" and value in signs else None

    def expect(wanted):
        if not sign(wanted):
            raise ValueError(f"expected {wanted}")

    def argument(ranges):
        if ranges and tokens[pos][0] == "cell" and tokens[pos + 1] == ("sign", ":"):
            first = take()[1]
            take()
            kind, last = take()
            if kind != "cell":
                raise ValueError("bad range")
            return ("range", first, last)
        return compare()

    def primary():
        kind, value = take()
        if kind in ("number", "cell"):
            return (kind, value)
        if kind == "name" and (value in FUNCTIONS or value == "IF"):
            expect("(")
            args = [argument(value != "IF")]
            while sign(","):
                args.append(argument(value != "IF"))
            expect(")")
            if value == "IF" and len(args) != 3:
                raise ValueError("IF needs three arguments")
            return ("call", value, args)
        if (kind, value) == ("sign", "("):
            node = compare()
            expect(")")
            return node
        raise ValueError(f"unexpected {value!r}")

    def power():
        base = primary()
        return ("op", "^", base, unary()) if sign("^") else base

    def unary():
        return ("minus", unary()) if sign("-") else power()

    def chain(signs, part):
        node = part()
        while True:
            found = sign(*signs)
            if not found:
                return node
            node = ("op", found, node, part())

    def compare():
        return chain(COMPARE, lambda: chain(("+", "-"), lambda: chain(("*", "/"), unary)))

    node = compare()
    if tokens[pos][0] != "end":
        raise ValueError("something is left over")
    return node
