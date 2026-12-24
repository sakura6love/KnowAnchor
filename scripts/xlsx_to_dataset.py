"""校验匿名标注，统一 Excel 和 CSV 为 JSON。"""
import csv,json,sys
from pathlib import Path
from openpyxl import load_workbook

def convert(path):
    if path.suffix.lower()==".xlsx":
        workbook=load_workbook(path,read_only=True,data_only=True)
        rows=workbook.active.values
        header=next(rows)
        records=[dict(zip(header,row)) for row in rows]
        workbook.close()
    else:
        with path.open(encoding="utf-8-sig",newline="") as stream:
            records=list(csv.DictReader(stream))
    seen=set()
    output=[]
    for number,row in enumerate(records,2):
        get=lambda key:str(row.get(key) or "").strip()
        key,text,status,page=map(get,["id","text","status","page"])
        if not key or key in seen or not text or status not in ("pending","confirmed","unmatched"):
            raise ValueError(f"第 {number} 行编号、文本或状态有误")
        if (status=="confirmed" or page) and (not page.isdigit() or int(page)<1):
            raise ValueError(f"第 {number} 行页码有误")
        seen.add(key)
        output.append(dict(id=key,text=text,status=status,page=int(page) if page else None))
    if not output:
        raise ValueError("空数据集")
    return output

if __name__=="__main__":
    Path(sys.argv[2]).write_text(json.dumps(convert(Path(sys.argv[1])),ensure_ascii=False,indent=2),encoding="utf8")
