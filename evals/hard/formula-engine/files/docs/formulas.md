# Formulas

`Sheet.set(name, content)` fills a cell and `Sheet.value(name)` returns its value: a number, a text, `None` for an empty
cell, `True` or `False` for a comparison, or an error.

## Operators, from the one that binds strongest

1. `^` power, from right to left: `2^3^2` is 512
2. `-` in front of a value: `-2^2` is -4, `2^-1` is 0.5, `--3` is 3
3. `*` `/`
4. `+` `-`
5. `=` `<>` `<` `<=` `>` `>=`

Spaces do not matter. Names of cells and functions may be written in small letters.

## Functions

- `IF(condition, then, else)`: only the chosen part is computed. A number other than 0 counts as true.
- `SUM`, `MIN`, `MAX`, `COUNT`: one or more arguments, each a value or a range such as `A1:B3`. In a range, only cells that
  hold a number count: empty cells, texts and comparisons are skipped. `COUNT` counts those numbers. `MIN` and `MAX` of
  nothing are 0. Ranges are allowed only as arguments of these four.

## Values

An empty cell counts as 0 in a calculation or a comparison. `/` gives an ordinary division.

## Errors

An error is a text that `value` returns:

- `#DIV/0!` for a division by zero
- `#VALUE!` when a text or a comparison result is used where a number is needed: with `^ * / + -`, with `<` and the
  like, or as a direct argument of `SUM` and the others. `=` and `<>` accept any two values.
- `#CYCLE!` for a cell that depends on itself, directly or through others, and for every cell that depends on such a cell
- `#ERROR!` for a formula that cannot be read, including an unknown function or a wrong number of arguments for `IF`

A calculation that uses an error gives that error; of two errors, the left one. This also holds for ranges, where cells
are taken row by row. A text that a user typed is a text, even if it looks like an error.

## Speed

A cell used many times is computed once: a column of 60 cells that each use the one above twice must not take
noticeably long. After `set`, `value` always gives the new result.
