"""扫描提交源文件。通过参数传入项目外的私有禁词表，每行一词。"""
import os,re,sys
from pathlib import Path

root=Path(__file__).resolve().parents[1]
private=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else root/".anonymity_banned.txt"
terms=[line.strip() for line in private.read_text(encoding="utf-8-sig").splitlines()
       if line.strip() and not line.strip().startswith("#")] if private.is_file() else []
if not terms:
    sys.exit("[ERROR/WARN] 缺少有效匿名禁词，无法完成检查")
pattern=re.compile(r"[\u4e00-\u9fff]{2,10}(大学|学院|老师|教授)|\b(university|college)\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}|1[3-9]\d{9}\b",re.I)
found=0
root=Path(__file__).resolve().parents[1]
for folder,dirs,files in os.walk(root):
    dirs[:]=[name for name in dirs if name not in (".git",".venv",".py312","node_modules","dist","__pycache__","runtime")]
    for filename in files:
        path=Path(folder)/filename
        if path.resolve()==private or filename in (".env",".anonymity_banned.txt") or path.resolve()==Path(__file__).resolve() or filename=="package-lock.json":
            continue
        try:
            lines=path.read_text(encoding="utf-8-sig").splitlines()
        except UnicodeError:
            print("需人工核查二进制文件",path.relative_to(root))
            continue
        for index,line in enumerate([str(path.relative_to(root)),*lines]):
            if pattern.search(line) or any(term.strip() and term.strip().lower() in line.lower() for term in terms):
                print(path.relative_to(root),index)
                found+=1
print("需复核",found)
sys.exit(int(found>0))
