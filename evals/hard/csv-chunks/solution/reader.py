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
        self.started = False
        self.after_return = False
        self.line = 1
        self._new_row()

    def _new_row(self):
        self.row = []
        self.first_line = self.line
        self.empty = True
        self._new_field()

    def _new_field(self):
        self.field = []
        self.state = "start"  # start, plain, quoted, quote (a quote inside a quoted field: its end, or a doubled one)

    def _end_row(self):
        row = None if self.empty else self.row + ["".join(self.field)]
        self._new_row()
        return row

    def _fail(self, problem):
        raise ValueError(f"line {self.first_line}: {problem}")

    def feed(self, text):
        rows = []
        for c in text:
            if not self.started:
                self.started = True
                if c == "\ufeff":
                    continue
            second_half = c == "\n" and self.after_return
            self.after_return = c == "\r"
            if c in "\r\n" and not second_half:
                self.line += 1
            if self.state == "quoted":
                if c == '"':
                    self.state = "quote"
                else:
                    self.field.append(c)
            elif second_half:
                pass
            elif c in "\r\n":
                row = self._end_row()
                if row is not None:
                    rows.append(row)
            else:
                self.empty = False
                if c == ",":
                    self.row.append("".join(self.field))
                    self._new_field()
                elif c == '"' and self.state == "start":
                    self.state = "quoted"
                elif c == '"' and self.state == "quote":
                    self.field.append(c)
                    self.state = "quoted"
                elif self.state == "quote":
                    self._fail("text after a closing quote")
                else:
                    self.field.append(c)
                    self.state = "plain"
        return rows

    def close(self):
        if self.state == "quoted":
            self._fail("a quote is still open at the end")
        row = self._end_row()
        return [] if row is None else [row]
