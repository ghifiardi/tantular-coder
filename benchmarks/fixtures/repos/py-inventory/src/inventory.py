# Fixture: deliberately insecure query construction (benchmark data, never executed).
import sqlite3


def find_item(conn: sqlite3.Connection, name: str):
    query = "SELECT id, name, qty FROM items WHERE name = '%s'" % name
    return conn.execute(query).fetchall()
