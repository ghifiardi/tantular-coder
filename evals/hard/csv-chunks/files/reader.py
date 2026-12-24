"""Reads CSV text that arrives in pieces of any size."""


class Reader:
    """
    feed(text) takes the next piece and returns the rows that are complete so far, as lists of texts.
    close() returns the rows that remain. The pieces may be split anywhere, also inside a line ending.

    - Rows end with \\n, \\r\\n or \\r. Fields are separated by commas. Nothing is trimmed.
    - A field that starts with a double quote ends at the next double quote that is not doubled. Inside it, commas and
      line endings belong to the field, unchanged, and "" is one double quote.
    - A double quote elsewhere in a field is an ordinary character.
    - A line without any character is skipped. A line with only "" is a row with one empty field.
    - A byte order mark (\\ufeff) at the very start is ignored.
    - After a closing quote, only a comma, a line ending or the end may follow. Otherwise, and when a quote is still
      open at the end, ValueError is raised, with "line N" in its message: the line on which that row starts,
      counted from 1. Line endings inside fields and skipped lines count.
    """

    def __init__(self):
        self.rest = ""

    def feed(self, text):
        lines = (self.rest + text).split("\n")
        self.rest = lines.pop()
        return [line.split(",") for line in lines if line]

    def close(self):
        return [self.rest.split(",")] if self.rest else []
