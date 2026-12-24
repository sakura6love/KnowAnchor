from collections import Counter
from .. import config
from .retriever import recall,prepare
from .evidence_verifier import verify
from . import concept_graph

def prior(history):
    """从已确认的滑动窗口重建进度，在跳章处截断旧先验。"""
    weights=Counter()
    for age,event in enumerate(reversed(history[-config.WINDOW:])):
        result=event["result"]
        if result["status"]=="confirmed":
            weights[result["candidates"][0]["chapter"]]+=config.DECAY**age
        if result.get("chapter_jump"):
            break
    return {key:value/sum(weights.values()) for key,value in weights.items() if value}

def _anchors(history):
    names=[]
    for event in history[-config.WINDOW:]:
        result=event.get("result") or {}
        if result.get("status")=="confirmed" and result.get("canonical_concept"):
            names.append(result["canonical_concept"])
    return names

def align(rows,text,history=(),aliases=(),baseline="full",conn=None,course=None):
    if "counts" not in rows[0]:
        prepare(dict(rows=rows))
    full=baseline=="full"
    chapter_prior=prior(history) if full else {}
    current=max(chapter_prior,key=chapter_prior.get,default="")
    context=" ".join(item["text"] for item in history[-2:]) if full else ""
    remote=bool(full and (config.MODEL or config.CHAT))
    remote_error=False
    try:
        items=list(recall(rows,text,context,current,aliases,baseline,conn,course,remote))
    except Exception:
        if not remote:
            raise
        remote_error=True
        remote=False
        items=list(recall(rows,text,context,current,aliases,baseline,conn,course,False))
    def relevance(item):
        parts=item["score_breakdown"]
        return parts["S_semantic"] if parts["S_semantic"] is not None else parts["S_lexical"]
    challenger=""
    if items and current:
        best=max(items,key=relevance)
        previous=max((relevance(item) for item in items if item["chapter"]==current),default=0)
        if (best["chapter"]!=current and relevance(best)>=config.JUMP_SCORE
                and relevance(best)-previous>config.JUMP_MARGIN):
            challenger=best["chapter"]
    jump=bool(challenger and history and history[-1]["result"].get("challenger")==challenger)
    if jump:
        chapter_prior={challenger:1.0}
    last=next((event["result"]["candidates"][0] for event in reversed(history)
               if event["result"]["status"]=="confirmed"),None)
    anchors=_anchors(history)
    graph_ready=False
    if conn is not None and course is not None:
        try:
            graph_ready=concept_graph.has_graph(conn,course)
        except Exception:
            graph_ready=False
    for item in items:
        parts=item["score_breakdown"]
        # 回退：教材相邻段落顺序图（无真实图谱时保留旧行为，避免破坏既有用例）
        fallback=float(bool(last and "chunk_id" in last and not jump and
            abs(int(item["chunk_id"])-int(last["chunk_id"]))<=1))
        sgraph=fallback
        conf=[]
        if graph_ready:
            try:
                names=concept_graph.names_in_quote(conn,course,item["quote"])
                sgraph,conf=concept_graph.score(conn,course,anchors,names)
            except Exception:
                sgraph=fallback
                conf=[]
        parts["S_graph"]=sgraph
        item["confusable_concepts"]=conf
        parts["S_chapter"]=chapter_prior.get(item["chapter"],0)
        values=[parts[key] for key in ("S_fused","S_context","S_chapter","S_graph","S_history")]
        item["score"]=round(sum(weight*value for weight,value in zip(config.WEIGHTS,values))
                            if full else parts["S_lexical"],6)
    items.sort(key=lambda item:-item["score"])
    result=verify(text,context,items[:3],remote,remote_error)
    result.update(chapter_prior=chapter_prior,chapter_jump=jump,challenger=challenger)
    return result

def revise(rows,history,current,aliases,conn,course):
    """只有联合重排与当前判断都指向旧候选，才更新原句。"""
    after=current["result"]
    if after["status"]!="confirmed":
        return
    target=after["candidates"][0]["chunk_id"]
    for offset in (1,2):
        if len(history)<offset:
            break
        previous=history[-offset]
        before=previous["result"]
        if before["status"]!="pending" or not 0<=current["time"]-previous["time"]<=60000:
            continue
        if not any(item.get("chunk_id")==target for item in before["candidates"]):
            continue
        joint=align(rows,previous["text"]+"。"+current["text"],history[:-offset],aliases,
                    conn=conn,course=course)
        if joint["status"]=="confirmed" and joint["candidates"][0]["chunk_id"]==target:
            joint.update(backfill=current["id"],relation="后文消歧",chapter_jump=False,challenger="",
                backfill_update=dict(old_status="pending",new_status="confirmed",
                    old_candidates=before["candidates"],new_concept=joint["canonical_concept"],
                    reason=joint["reason"]))
            yield previous,joint
