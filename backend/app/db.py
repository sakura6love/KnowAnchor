import sqlite3
import json
from contextlib import contextmanager
from . import config


def _connect():
    conn=sqlite3.connect(config.DATA/"anchor.db",timeout=30)
    conn.row_factory=sqlite3.Row
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


# 事务保证事件、修订和索引一致。二进制附件单独保存在本地。
@contextmanager
def database():
    """短事务连接：with 内提交。禁止在内部执行网络请求。"""
    conn=_connect()
    try:
        with conn:
            yield conn
    finally:
        conn.close()


@contextmanager
def raw_connection():
    """事务外连接（自动提交）：供网络检索期间做必要的向量缓存读写，避免长事务持锁。"""
    conn=_connect()
    conn.isolation_level=None
    try:
        yield conn
    finally:
        conn.close()


def init():
    with raw_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
    with database() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS courses(id INTEGER PRIMARY KEY,name TEXT,book TEXT);
        CREATE TABLE IF NOT EXISTS events(course INTEGER,id TEXT,time INTEGER,payload TEXT,PRIMARY KEY(course,id));
        CREATE TABLE IF NOT EXISTS aliases(id INTEGER PRIMARY KEY,course INTEGER,phrase TEXT,term TEXT,chapter TEXT,active INTEGER DEFAULT 1);
        CREATE TABLE IF NOT EXISTS chunk_vectors(
          course_id INTEGER,chunk_id TEXT,model_name TEXT,vector_blob BLOB,
          PRIMARY KEY(course_id,chunk_id,model_name));
        """)
        known={row[1] for row in conn.execute("PRAGMA table_info(aliases)")}
        for name,kind in dict(context_hint="TEXT DEFAULT ''",hit_count="INTEGER DEFAULT 0",
                created_at="TEXT",updated_at="TEXT",revoked_at="TEXT").items():
            if name not in known:
                conn.execute(f"ALTER TABLE aliases ADD COLUMN {name} {kind}")
        conn.execute("""UPDATE aliases SET created_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
                     WHERE created_at IS NULL""")
        from .core.retriever import prepare
        for row in conn.execute("SELECT id,book FROM courses").fetchall():
            book=json.loads(row["book"])
            if "index_version" not in book:
                prepare(book)
                conn.execute("UPDATE courses SET book=? WHERE id=?",(json.dumps(book),row["id"]))


def entries(conn,course):
    return [json.loads(row[0]) for row in conn.execute(
        "SELECT payload FROM events WHERE course=? ORDER BY time,rowid",(course,))]


def memory(conn,course):
    return [dict(row) for row in conn.execute("SELECT * FROM aliases WHERE course=?",(course,))]
