"""逐条独立比较相同语料上的三种检索策略，输出状态准确率与已标页码命中率。"""
import csv,json,sys
from pathlib import Path
from ..config import DATA
from ..core.pdf_parser import sample,parse
from ..core.dynamic_aligner import align

def run(records,rows):
    report={}
    details=[]
    for method in ("literal","bm25","full"):
        good=hits=pages=0
        for record in records:
            result=align(rows,record["text"],baseline=method)
            items=result["candidates"]
            page=items[0]["page"] if items else None
            good+=int(result["status"]==record["status"])
            if record.get("page"):
                pages+=1
                hits+=int(record["page"]==page)
            details.append([method,record["id"],result["mode"],result["status"],page])
        report[method]=dict(total=len(records),accuracy=round(good/len(records),4),hit1=round(hits/pages,4) if pages else None)
    with (DATA/"benchmark.csv").open("w",encoding="utf-8-sig",newline="") as output:
        writer=csv.writer(output)
        writer.writerow(["method","id","mode","status","page"])
        writer.writerows(details)
    (DATA/"benchmark.json").write_text(json.dumps(report,indent=2),encoding="utf8")
    (DATA/"benchmark.md").write_text("|方法|条数|状态准确率|Hit@1|\n|---|---|---|---|\n"+
        "".join(f"|{method}|{row['total']}|{row['accuracy']}|{row['hit1']}|\n" for method,row in report.items()),encoding="utf8")
    return report

if __name__=="__main__":
    raw=Path(sys.argv[2]).read_bytes() if len(sys.argv)>2 else sample()
    print(run(json.loads(Path(sys.argv[1]).read_text(encoding="utf8")),parse(raw)["rows"]))
