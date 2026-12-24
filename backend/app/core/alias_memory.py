import re

def tokens(value):
    return set(re.findall(r"[a-z0-9+]+|[\u4e00-\u9fff]",value.lower()))

def scoped(text,context,current,chapters,aliases,course):
    """课程与章节是边界，提示词限制同形口语在不同上下文中的影响。"""
    for item in aliases:
        if item["course"]!=course or item["active"]!=1 or item["phrase"] not in text:
            continue
        scope=item["chapter"]
        if scope and (current not in chapters or scope not in chapters or
                      abs(chapters.index(current)-chapters.index(scope))>1):
            continue
        hints=tokens(item.get("context_hint") or "")
        overlap=len(hints & tokens(context+" "+text.replace(item["phrase"],"")))
        if hints and not overlap:
            continue
        yield item, (.6+.4*overlap/len(hints) if hints else .7)

def record(conn,course,hit):
    for key in hit.get("alias_ids",[]):
        conn.execute("""UPDATE aliases SET hit_count=hit_count+1,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND course=? AND active=1""",(key,course))
