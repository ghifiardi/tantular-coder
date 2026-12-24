"""A small spreadsheet. The rules are in docs/formulas.md."""
import re

from .parser import parse


class Failure(Exception):
    """An error inside a calculation, kept apart from texts that look like one."""


def split(name):
    letters, digits = re.fullmatch(r"([A-Z]+)([0-9]+)", name).groups()
    column = 0
    for letter in letters:
        column = column * 26 + ord(letter) - 64
    return column, int(digits)


def join(column, row):
    letters = ""
    while column:
        column, rest = divmod(column - 1, 26)
        letters = chr(65 + rest) + letters
    return f"{letters}{row}"


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def number(value):
    if value is None:
        return 0
    if not is_number(value):
        raise Failure("#VALUE!")
    return value


class Sheet:
    def __init__(self):
        self.cells = {}
        self.done = {}
        self.busy = []
        self.cyclic = set()

    def set(self, name, content):
        """Content: a number, a text, None for an empty cell, or a formula that starts with '='."""
        self.cells[name.upper()] = content
        self.done = {}

    def value(self, name):
        try:
            return self._cell(name.upper())
        except Failure as error:
            return str(error)

    def _cell(self, name):
        content = self.cells.get(name)
        if not (isinstance(content, str) and content.startswith("=")):
            return content
        if name in self.busy:
            self.cyclic.update(self.busy[self.busy.index(name):])
            raise Failure("#CYCLE!")
        if name not in self.done:
            self.busy.append(name)
            try:
                try:
                    result = (True, self._run(parse(content[1:])))
                except ValueError:
                    result = (False, "#ERROR!")
                except Failure as error:
                    result = (False, str(error))
            finally:
                self.busy.pop()
            if name in self.cyclic:
                self.cyclic.discard(name)
                result = (False, "#CYCLE!")
            self.done[name] = result
        ok, value = self.done[name]
        if not ok:
            raise Failure(value)
        return value

    def _numbers(self, node):
        if node[0] != "range":
            return [number(self._run(node))]
        (c1, r1), (c2, r2) = split(node[1]), split(node[2])
        found = []
        for row in range(min(r1, r2), max(r1, r2) + 1):
            for column in range(min(c1, c2), max(c1, c2) + 1):
                value = self._cell(join(column, row))
                if is_number(value):
                    found.append(value)
        return found

    def _run(self, node):
        kind = node[0]
        if kind == "number":
            return node[1]
        if kind == "cell":
            return self._cell(node[1])
        if kind == "minus":
            return -number(self._run(node[1]))
        if kind == "call":
            name, args = node[1], node[2]
            if name == "IF":
                test = self._run(args[0])
                if not isinstance(test, bool):
                    test = number(test) != 0
                return self._run(args[1] if test else args[2])
            found = [n for arg in args for n in self._numbers(arg)]
            if name == "SUM":
                return sum(found)
            if name == "COUNT":
                return len(found)
            return (min if name == "MIN" else max)(found, default=0)
        sign, left, right = node[1], self._run(node[2]), self._run(node[3])
        if sign in ("=", "<>"):
            left, right = (0 if side is None else side for side in (left, right))
            same = left == right and isinstance(left, bool) == isinstance(right, bool)
            return same if sign == "=" else not same
        left, right = number(left), number(right)
        if sign == "+":
            return left + right
        if sign == "-":
            return left - right
        if sign == "*":
            return left * right
        if sign == "<":
            return left < right
        if sign == "<=":
            return left <= right
        if sign == ">":
            return left > right
        if sign == ">=":
            return left >= right
        try:
            return left / right if sign == "/" else left ** right
        except ZeroDivisionError:
            raise Failure("#DIV/0!")
