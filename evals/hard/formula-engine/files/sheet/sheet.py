"""A small spreadsheet. The rules are in docs/formulas.md."""
from .parser import parse


class Sheet:
    def __init__(self):
        self.cells = {}

    def set(self, name, content):
        """Content: a number, a text, None for an empty cell, or a formula that starts with '='."""
        self.cells[name] = content

    def value(self, name):
        content = self.cells.get(name)
        if isinstance(content, str) and content.startswith("="):
            return self._run(parse(content[1:]))
        return content

    def _run(self, node):
        kind = node[0]
        if kind == "number":
            return node[1]
        if kind == "cell":
            return self.value(node[1]) or 0
        left, right = self._run(node[2]), self._run(node[3])
        if node[1] == "+":
            return left + right
        if node[1] == "-":
            return left - right
        if node[1] == "*":
            return left * right
        return left / right
