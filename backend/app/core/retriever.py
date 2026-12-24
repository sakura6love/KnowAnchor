import math
import re
from collections import Counter
import httpx
from .. import config
import hashlib,json
from .alias_memory import scoped

# 双语短语只扩展查询，不存页码或结果。确认必须另行核对原文。
# 仅离线时使用的有限短语提示，不能替代多语模型。
LEXICON = {
    "缓存":"cache","踢掉":"eviction","淘汰":"eviction","条目":"entries",
    "很久不用":"cold","锁":"lock","上锁":"lock","资源":"resources",
    "时间片轮转":"round robin","轮转调度":"round robin","时间片":"time slice",
    "队尾":"tail queue","队伍最后":"tail queue","最后面":"tail queue",
    "轮流":"turns process","抢占":"preemption","打断":"interrupt",
    "进程":"process","调度":"scheduling scheduler","运行":"running",
    "换别人":"another process interrupt","换人":"another process interrupt",
    "先来先服务":"fifo","先进先出":"fifo","到达顺序":"arrival order",
    "虚拟内存":"virtual memory","物理内存":"physical memory","缺页":"page fault",
    "页表":"page table","分页":"paging","栈":"stack","后进先出":"lifo",
    "队列":"queue","死锁":"deadlock","互斥锁":"mutex","信号量":"semaphore",
    "线程":"thread","上下文切换":"context switch","学习率":"learning rate",
    "梯度下降":"gradient descent","反向传播":"backpropagation",
    "二叉树":"binary tree","递归":"recursion","哈希表":"hash table"
}


def words(text):
    return re.findall(r"[a-zA-Z][a-zA-Z0-9]*(?:\+{1,2}|(?:-[a-zA-Z]+)*)?",text)

def lower(text):
    return [word.lower() for word in words(text)]

def prepare(book):
    """每本教材一次性写入词频、文档频率与长度。旧库保留原框和页码。"""
    rows=book["rows"]
    freq=Counter()
    for index,row in enumerate(rows):
        counts=Counter(lower(row["quote"]))
        row.update(counts=dict(counts),length=sum(counts.values()),chunk_id=str(index))
        freq.update(counts.keys())
    avg=sum(row["length"] for row in rows)/len(rows) or 1
    for row in rows:
        row["avg"]=avg
        row["idf"]={token:math.log((len(rows)+1)/(freq[token]+.5)) for token in row["counts"]}
    book["index_version"]=2

def request(endpoint,body):
    # trust_env=False：避免系统代理/NO_PROXY（如含 IPv6 [::1]）导致 httpx 解析 URL 失败。
    response=httpx.post(config.URL+endpoint,json=body,timeout=config.TIMEOUT,
        headers={"Authorization":"Bearer "+config.KEY},trust_env=False)
    response.raise_for_status()
    return response.json()

def dense(conn,course,rows,text):
    """按端点、课程和模型隔离缓存，查询和段落均可跨进程复用。"""
    model=config.URL+"|"+config.MODEL
    pairs=[("q:"+hashlib.sha256(text.encode()).hexdigest(),text)]
    pairs.extend((row["chunk_id"],row["quote"]) for row in rows)
    cache={}
    if conn is not None:
        for key,blob in conn.execute("""SELECT chunk_id,vector_blob FROM chunk_vectors
            WHERE course_id=? AND model_name=? AND (chunk_id NOT LIKE 'q:%' OR chunk_id=?)""",
            (course,model,pairs[0][0])):
            cache[key]=json.loads(blob)
    missing=[pair for pair in pairs if pair[0] not in cache]
    for start in range(0,len(missing),32):
        batch=missing[start:start+32]
        result=request("/embeddings",dict(model=config.MODEL,input=[value for key,value in batch]))
        items=sorted(result["data"],key=lambda item:item["index"])
        if [item["index"] for item in items]!=list(range(len(batch))):
            raise ValueError("向量数量异常")
        for (key,_),item in zip(batch,items):
            vector=item["embedding"]
            if not vector or not all(map(math.isfinite,vector)) or not any(vector):
                raise ValueError("向量无效")
            cache[key]=vector
            if conn is not None:
                conn.execute("INSERT OR REPLACE INTO chunk_vectors VALUES(?,?,?,?)",
                    (course,key,model,json.dumps(vector).encode()))
    query=cache[pairs[0][0]]
    def cosine(vector):
        if len(query)!=len(vector):
            raise ValueError("向量维度不一致")
        dot=lambda left,right:sum(first*second for first,second in zip(left,right))
        return dot(query,vector)/math.sqrt(dot(query,query)*dot(vector,vector))
    return [cosine(cache[key]) for key,value in pairs[1:]]

def expand(text):
    return set(lower(text)) | {token for phrase,terms in LEXICON.items()
                               if phrase in text for token in lower(terms)}

def recall(rows,text,context,chapter,aliases,baseline,conn,course,remote):
    vectors=dense(conn,course,rows,text) if remote and config.MODEL else None
    local=not remote and baseline!="literal"
    query=expand(text) if local else set(lower(text))
    history=expand(context) if local else set(lower(context))
    chapters=list(dict.fromkeys(row["chapter"] for row in rows))
    memory=list(scoped(text,context,chapter,chapters,aliases,course)) if baseline=="full" else []
    for index,row in enumerate(rows):
        counts=row["counts"]
        hits=query.intersection(counts)
        raw=sum(row["idf"][token]*counts[token]*2.2/
                (counts[token]+1.2*(.25+.75*row["length"]/row["avg"])) for token in hits)
        coverage=len(hits)/max(1,len(query))
        lexical=.75*coverage+.25*raw/(raw+.35)
        related=[(alias,weight) for alias,weight in memory
                 if alias["chapter"] in ("",row["chapter"]) and alias["term"].lower() in row["quote"].lower()]
        similarity=vectors[index] if vectors else None
        fusion=lexical if similarity is None else config.DENSE_WEIGHT*max(0,similarity)+(1-config.DENSE_WEIGHT)*lexical
        if not hits and not related and (similarity is None or similarity<config.MIN_MATCH):
            if not (remote and config.CHAT and vectors is None):
                continue
        yield dict(page=row["page"],chapter=row["chapter"],quote=row["quote"],bbox=row["bbox"],
            chunk_id=row["chunk_id"],hits=sorted(hits),aliases=[alias["term"] for alias,_ in related],
            alias_ids=[alias["id"] for alias,_ in related],score_breakdown=dict(
            BM25=raw,S_lexical=lexical,S_semantic=similarity,coverage=coverage,
            S_fused=fusion,
            S_context=len(history.intersection(counts))/max(1,len(history)),
            S_history=max((weight for _,weight in related),default=0)))
