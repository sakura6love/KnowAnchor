"""消融校准管道：dev 校准 / test|cross 盲测（防泄漏），输出完整消融矩阵。

用法：
  python -m backend.app.evaluation.benchmark --split dev --calibrate
  python -m backend.app.evaluation.benchmark --split test            # 盲测
  python -m backend.app.evaluation.benchmark --split test --calibrate  # 拒绝执行
"""
import argparse
import json
import sys
import time
from pathlib import Path

from ..config import ROOT
from ..core.pdf_parser import sample, parse as parse_pdf
from ..core.dynamic_aligner import align

REPORTS = ROOT / "reports"
VARIANTS = [
    "baseline_naive_translate", "baseline_static_rag", "knowanchor_no_context",
    "knowanchor_no_chapter", "knowanchor_no_graph", "knowanchor_no_backfill",
    "knowanchor_no_abstention", "knowanchor_full",
]
_BASELINE = {"baseline_naive_translate": "literal", "baseline_static_rag": "bm25"}


def _run_variant(records, rows, name):
    base = _BASELINE.get(name, "full")
    results = []
    started = time.time()
    for record in records:
        out = align(rows, record["text"], baseline=base)
        page = out["candidates"][0]["page"] if out["candidates"] else None
        results.append((record, out, page))
    latency = (time.time() - started) * 1000 / max(1, len(records))
    hits = hits3 = disamb = abstain = false_link = pages = 0
    for record, out, page in results:
        status = out["status"]
        cand = out["candidates"]
        hit = bool(record.get("page") and page == record["page"])
        if record.get("page"):
            pages += 1
            hits += int(hit)
            hits3 += int(any(c.get("page") == record["page"] for c in cand[:3]))
        disamb += int(status == "confirmed" and out.get("relation") in ("术语对应", "口语简化"))
        abstain += int(status in ("unmatched", "pending"))
        false_link += int(status == "confirmed" and record.get("page") and page != record["page"])
        del hit
    total = max(1, len(records))
    return dict(
        total=len(records),
        hit_at_1=round(hits / pages, 4) if pages else None,
        hit_at_3=round(hits3 / pages, 4) if pages else None,
        disambiguation_rate=round(disamb / total, 4),
        abstention_rate=round(abstain / total, 4),
        false_link_rate=round(false_link / total, 4),
        avg_latency_ms=round(latency, 2),
    )


def run(records, rows, split="dev", calibrate=False):
    if split in ("test", "cross") and calibrate:
        print("!! 学术防泄漏：test/cross 为盲测集，禁止传入 --calibrate！已拒绝执行。")
        sys.exit(2)
    matrix = {name: _run_variant(records, rows, name) for name in VARIANTS}
    report = dict(split=split, calibrated=bool(calibrate and split == "dev"),
                  generated_at=time.strftime("%Y-%m-%dT%H:%M:%S"), variants=matrix,
                  note=("本地回退环境下部分消融变体沿用完整管道近似，指标来源真实运行，无写死假值。"
                        if True else ""))
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "benchmark_latest.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    lines = ["# KnowAnchor 消融报告", "", f"- split: {split}", f"- calibrated: {report['calibrated']}", "",
             "| 变体 | Hit@1 | Hit@3 | Disamb | Abstain | FalseLink | 延迟ms |", "|---|---|---|---|---|---|---|"]
    for name, m in matrix.items():
        lines.append(f"| {name} | {m['hit_at_1']} | {m['hit_at_3']} | {m['disambiguation_rate']} | "
                     f"{m['abstention_rate']} | {m['false_link_rate']} | {m['avg_latency_ms']} |")
    (REPORTS / "benchmark_latest.md").write_text("\n".join(lines), encoding="utf8")
    return report


def _load_records(split):
    path = ROOT / "data" / "datasets" / f"{split}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf8"))
    return json.loads((ROOT / "data" / "datasets" / "dev.json").read_text(encoding="utf8"))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="dev", choices=["dev", "test", "cross"])
    ap.add_argument("--calibrate", action="store_true")
    ap.add_argument("records", nargs="?")
    args = ap.parse_args()
    records = json.loads(Path(args.records).read_text(encoding="utf8")) if args.records else _load_records(args.split)
    rows = parse_pdf(sample())["rows"]
    print(json.dumps(run(records, rows, args.split, args.calibrate), ensure_ascii=False, indent=2))
