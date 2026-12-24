import json
from ..db import entries,memory
from .alias_memory import record
from .dynamic_aligner import align,revise


def begin(conn,course,event,media):
    """阶段①（短事务）：落盘原始记录，文本/音频标 processing，媒体标 offline_draft。

    返回 ("cached", 已有结果) 或 ("new", 快照)，快照含历史与习惯记忆用于事务外计算。
    """
    cached=conn.execute("SELECT payload FROM events WHERE course=? AND id=?",(course,event.id)).fetchone()
    if cached:
        return ("cached",json.loads(cached[0]))
    state="processing" if event.kind in ("text","audio") else "offline_draft"
    item=dict(**event.model_dump(),state=state,revision=1,media=media,result=None)
    conn.execute("INSERT INTO events VALUES(?,?,?,?)",(course,event.id,event.time,json.dumps(item)))
    history=[row for row in entries(conn,course) if row.get("result") and row["kind"] in ("text","audio")
             and row.get("session")==event.session and row["time"]<=event.time and row["id"]!=event.id]
    aliases=memory(conn,course)
    return ("new",dict(item=item,history=history,aliases=aliases))


def refine(book,event,snapshot,course,conn):
    """阶段②（事务外，禁止持写锁）：检索 / LLM 核验 / 后文回填，仅做必要的向量缓存读写。"""
    item=snapshot["item"]
    history=snapshot["history"]
    aliases=snapshot["aliases"]
    backfills=[]
    if event.text and event.kind in ("text","audio"):
        item["result"]=align(book["rows"],event.text,history,aliases,conn=conn,course=course)
        for old,update in revise(book["rows"],history,item,aliases,conn,course):
            old_live=(old.get("result") or {}).get("live")
            if old_live and not update.get("live"):
                update["live"]=dict(old_live,backfilled=True)
            backfills.append((old,update))
        item["state"]="refined"
    else:
        item["state"]="stored"
    return item,backfills


def finalize(conn,course,item,backfills):
    """阶段③（短事务）：写回精校结果、习惯记忆计数与后文回填修订。"""
    conn.execute("UPDATE events SET payload=? WHERE course=? AND id=?",(json.dumps(item),course,item["id"]))
    result=item.get("result")
    if result and result["status"]=="confirmed":
        record(conn,course,result["candidates"][0])
    for old,update in backfills:
        old.update(original=old["result"],result=update,revision=2)
        conn.execute("UPDATE events SET payload=? WHERE course=? AND id=?",(json.dumps(old),course,old["id"]))
        # 后文回填收敛：同步标记关联疑问项已随下文补充解答
        conn.execute("UPDATE confusion_items SET resolved_by_backfill=1 WHERE course_id=? AND utterance_id=?",
                     (course,old["id"]))
