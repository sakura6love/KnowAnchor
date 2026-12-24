"""课堂实时分块服务：ASR 串行闸门 → 检索 → 单次 LLM（译文+对齐）→ 短事务入库/回填。"""
import json
import re
import threading

from .. import db
from . import asr_service
from .alias_memory import record
from .dynamic_aligner import align, revise

# 同一进程内 SenseVoice 并发上限为 1：后续分块排队等待，避免把免费额度/限流打爆。
_ASR_GATE = threading.BoundedSemaphore(1)
MAX_CHUNK_BYTES = 4_000_000

# ASR 在静音、噪声或极短停顿上偶尔输出“No. 18.”“H。”“18。”“Mのそに。”等幻听。
# 这里只拦截能明确判定为噪声的短碎片；正常短答（对/好/OK/No 等）保留，
# 较长文本一律放行，不用黑名单误删真实课堂内容。
_KANA = re.compile(r"[\u3040-\u30ff]")
_NUMERIC = re.compile(r"(?:(?:no|number)\.?\s*)?\d+[.。、]?", re.IGNORECASE)
_SHORT_OK = {
    "对", "好", "是", "不", "嗯", "哦", "啊", "呢", "行", "请", "会", "有", "没",
    "是的", "好的", "对的", "不是", "没有", "可以", "老师", "谢谢", "然后", "所以", "但是", "为什么",
    "怎么", "什么", "哪个", "哪里", "这个", "那个", "一个", "一下", "等等", "请问", "明白", "理解",
    "ok", "okay", "yes", "no", "hi", "hello", "bye", "why", "what", "how", "who", "when", "where",
    "which", "and", "but", "so", "or", "if", "then", "because", "for", "please", "thanks", "thank",
}


def transcript_noise(text: str) -> str:
    """返回噪声原因；空串表示文本通过保守质量门。"""
    raw = (text or "").strip()
    if not raw:
        return "空文本"
    compact = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "", raw)
    if not compact:
        return "无有效字符"
    if _KANA.search(raw):
        return "疑似非课堂语种的噪声转写"
    if _NUMERIC.fullmatch(raw):
        return "疑似数字或序号的幻听"
    if len(compact) <= 3 and compact.lower() not in _SHORT_OK:
        return "疑似极短碎片幻听"
    return ""


def get_existing(cid: int, event_id: str):
    with db.database() as conn:
        row = conn.execute("SELECT payload FROM events WHERE course=? AND id=?", (cid, event_id)).fetchone()
        return json.loads(row[0]) if row else None


def course_exists(cid: int) -> bool:
    with db.database() as conn:
        return bool(conn.execute("SELECT 1 FROM courses WHERE id=?", (cid,)).fetchone())


def list_pending(cid: int):
    """调试/验收用：当前课程里还没有精校结果的实时事件。"""
    with db.database() as conn:
        rows = db.entries(conn, cid)
    return [row for row in rows if row.get("kind") in ("audio", "text") and not row.get("result")]


def transcribe(raw: bytes, filename: str, content_type: str) -> str:
    """唯一 ASR 入口；闸门覆盖整个网络请求，确保并发数为 1。"""
    with _ASR_GATE:
        text = asr_service.transcribe(raw, filename, content_type)
    return (text or "").strip()


def process_audio(cid: int, chunk, raw: bytes, filename: str, content_type: str, media: str):
    text = transcribe(raw, filename, content_type)
    if not text or transcript_noise(text):
        return None
    return _process(cid, chunk, text, media, "audio")


def process_text(cid: int, chunk):
    text = (chunk.text or "").strip()
    if not text:
        raise ValueError("请输入课堂原话")
    return _process(cid, chunk, text, "", "text")


def _process(cid: int, chunk, text: str, media: str, kind: str):
    with db.database() as conn:
        cached = conn.execute("SELECT payload FROM events WHERE course=? AND id=?",
                              (cid, chunk.id)).fetchone()
        if cached:
            return json.loads(cached[0])
        course_row = conn.execute("SELECT book FROM courses WHERE id=?", (cid,)).fetchone()
        if not course_row:
            raise LookupError("课程不存在")
        book = json.loads(course_row["book"])
        history = [row for row in db.entries(conn, cid)
                   if row.get("result") and row.get("kind") in ("text", "audio")
                   and row.get("session") == chunk.session
                   and row["time"] <= chunk.time and row["id"] != chunk.id]
        aliases = db.memory(conn, cid)

    # 事务外：检索/向量缓存、一次合并 LLM、核验、后文回填判定。
    with db.raw_connection() as rconn:
        result = align(book["rows"], text, history, aliases, conn=rconn, course=cid, live=True)
        live_info = result.setdefault("live", {})
        if live_info:
            live_info["seq"] = getattr(chunk, "seq", 0)
            live_info["duration_ms"] = getattr(chunk, "duration_ms", 0)
        item = dict(
            id=chunk.id, kind=kind, text=text, time=chunk.time, session=chunk.session,
            is_confused=False, state="refined", revision=1, media=media, result=result,
        )
        backfills = []
        if result.get("status") == "confirmed":
            for old, update in revise(book["rows"], history, item, aliases, rconn, cid):
                old_live = (old.get("result") or {}).get("live")
                if old_live and not update.get("live"):
                    # 后文回填只更新锚定状态，不能把原句的译文与术语丢掉。
                    update["live"] = dict(old_live, backfilled=True)
                backfills.append((old, update))

    # 短事务写回：事件、已确认术语记忆、后文回填修订与疑问收敛。
    with db.database() as conn:
        existing = conn.execute("SELECT payload FROM events WHERE course=? AND id=?",
                                (cid, item["id"])).fetchone()
        if existing:
            return json.loads(existing[0])
        conn.execute("INSERT INTO events VALUES(?,?,?,?)",
                     (cid, item["id"], item["time"], json.dumps(item, ensure_ascii=False)))
        if result.get("status") == "confirmed" and result.get("candidates"):
            record(conn, cid, result["candidates"][0])
        for old, update in backfills:
            old.update(original=old["result"], result=update, revision=(old.get("revision") or 1) + 1)
            conn.execute("UPDATE events SET payload=? WHERE course=? AND id=?",
                         (json.dumps(old, ensure_ascii=False), cid, old["id"]))
            conn.execute("UPDATE confusion_items SET resolved_by_backfill=1 WHERE course_id=? AND utterance_id=?",
                         (cid, old["id"]))
    return item
