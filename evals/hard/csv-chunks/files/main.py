import sys

from reader import Reader


def rows(stream, size=4096):
    reader = Reader()
    while True:
        piece = stream.read(size)
        if not piece:
            break
        yield from reader.feed(piece)
    yield from reader.close()


if __name__ == "__main__":
    for row in rows(sys.stdin):
        print(row)
