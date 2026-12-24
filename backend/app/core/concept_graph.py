"""课程概念关系图谱：真实节点/边，双模式构建（LLM 或共现回退），并为 S_graph 供分。

边类型严格四类：prerequisite / part_of / related / contrast。
- 只有 prerequisite / part_of / related 可从“已确认锚点”向外传播加分；
- contrast（易混）绝不加分，只作为 confusable_concepts 透传给证据卡。
"""
import re
from collections import Counter

EDGE_TYPES = {"prerequisite", "part_of", "related", "contrast"}
PROPAGATE = {"prerequisite", "part_of", "related"}


def _norm(name):
    return re.sub(r"\s+", " ", (name or "").strip())


def has_graph(conn, course):
    row = conn.execute("SELECT 1 FROM concept_edges WHERE course_id=? LIMIT 1", (course,)).fetchone()
    return row is not None


def upsert_node(conn, course, name, page_or_slide="", doc_id=None, source="cooccurrence_fallback"):
    name = _norm(name)
    if not name:
        return None
    row = conn.execute("SELECT id FROM concept_nodes WHERE course_id=? AND canonical_name=?",
                       (course, name)).fetchone()
    if row:
        return row["id"]
    cur = conn.execute(
        "INSERT INTO concept_nodes(course_id,canonical_name,zh_name,doc_id,page_or_slide,chunk_id,"
        "mention_count,confirmed_count,confused_count,source) VALUES(?,?,?,?,?,?,?,?,?,?)",
        (course, name, "", doc_id, str(page_or_slide), "", 1, 0, 0, source))
    return cur.lastrowid


def add_edge(conn, course, src_name, dst_name, edge_type, weight=1.0, reason="", source="cooccurrence_fallback"):
    if edge_type not in EDGE_TYPES:
        raise ValueError(edge_type)
    sid = upsert_node(conn, course, src_name, source=source)
    tid = upsert_node(conn, course, dst_name, source=source)
    if not sid or not tid or sid == tid:
        return
    exists = conn.execute(
        "SELECT id FROM concept_edges WHERE course_id=? AND source_node_id=? AND target_node_id=? AND edge_type=?",
        (course, sid, tid, edge_type)).fetchone()
    if exists:
        return
    conn.execute("INSERT INTO concept_edges(course_id,source_node_id,target_node_id,edge_type,reason,weight,source)"
                 " VALUES(?,?,?,?,?,?,?)", (course, sid, tid, edge_type, reason, float(weight), source))


def names_in_quote(conn, course, quote):
    text = (quote or "").lower()
    rows = conn.execute("SELECT canonical_name FROM concept_nodes WHERE course_id=?", (course,)).fetchall()
    return [r["canonical_name"] for r in rows if r["canonical_name"] and r["canonical_name"].lower() in text]


def score(conn, course, anchor_names, candidate_names):
    """从已确认锚点沿可传播边向候选概念加分（上限封顶），并返回易混概念（contrast 不加分）。"""
    if not anchor_names or not candidate_names:
        return 0.0, []
    nodes = {r["id"]: r for r in conn.execute("SELECT * FROM concept_nodes WHERE course_id=?", (course,))}
    by_name = {r["canonical_name"].lower(): r["id"] for r in nodes.values()}
    anchors = {by_name[a.lower()] for a in anchor_names if a and a.lower() in by_name}
    candidates = {by_name[c.lower()]: c for c in candidate_names if c and c.lower() in by_name}
    if not anchors or not candidates:
        return 0.0, []
    score_value = 0.0
    confusable = set()
    for edge in conn.execute("SELECT * FROM concept_edges WHERE course_id=?", (course,)).fetchall():
        src, dst, kind = edge["source_node_id"], edge["target_node_id"], edge["edge_type"]
        if kind == "contrast":
            if src in candidates and dst in nodes:
                confusable.add(nodes[dst]["canonical_name"])
            if dst in candidates and src in nodes:
                confusable.add(nodes[src]["canonical_name"])
            continue
        if kind in PROPAGATE and src in anchors and dst in candidates:
            score_value += float(edge["weight"] or 1.0) * 0.5
    return round(min(1.0, score_value), 4), sorted(confusable)


def build_from_chunks(conn, course):
    """共现 + 标题层级回退构建（不消耗 Token，source=cooccurrence_fallback）。"""
    chunks = conn.execute("SELECT * FROM doc_chunks WHERE course_id=?", (course,)).fetchall()
    term_counter = Counter()
    chunk_terms = []
    headings = []
    for chunk in chunks:
        text = chunk["text"] or ""
        terms = set(re.findall(r"[A-Z][A-Za-z]{1,}|[A-Za-z]{4,}", text))
        terms = {t for t in terms if len(t) >= 2}
        chunk_terms.append((chunk, terms))
        term_counter.update(terms)
        if chunk["heading_path"]:
            headings.append(chunk["heading_path"].split(" / ")[-1])
    keep = {name for name in term_counter if term_counter[name] >= 1}
    for name in keep:
        upsert_node(conn, course, name, source="cooccurrence_fallback")
    for chunk, terms in chunk_terms:
        picked = sorted(terms & keep)[:8]
        for i in range(len(picked)):
            for j in range(i + 1, len(picked)):
                add_edge(conn, course, picked[i], picked[j], "related",
                         weight=0.4, reason="同段共现", source="cooccurrence_fallback")
        if (chunk["doc_role"] or "") == "glossary" and len(picked) >= 2:
            add_edge(conn, course, picked[0], picked[1], "contrast",
                     weight=0.6, reason="词表易混对", source="cooccurrence_fallback")
    for a, b in zip(headings, headings[1:]):
        if a and b and a != b:
            add_edge(conn, course, a, b, "prerequisite", weight=0.8,
                     reason="标题顺序", source="cooccurrence_fallback")


def graph_payload(conn, course):
    nodes = [dict(r) for r in conn.execute("SELECT * FROM concept_nodes WHERE course_id=?", (course,))]
    edges = [dict(r) for r in conn.execute("SELECT * FROM concept_edges WHERE course_id=?", (course,))]
    source = "llm_extracted" if any(n.get("source") == "llm_extracted" for n in nodes) else "cooccurrence_fallback"
    return dict(nodes=nodes, edges=edges, source=source)
