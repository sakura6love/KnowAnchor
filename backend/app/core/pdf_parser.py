import re
import math
from collections import Counter
from statistics import median
import pymupdf as pdf

def parse(raw):
    """按页提取行框，先统计重复边栏再分章合并，旋转后归一化。"""
    pages=[]
    repeats=Counter()
    rows=[]
    tree=[]
    path=[]
    with pdf.open(stream=raw,filetype="pdf") as doc:
        if doc.needs_pass or len(doc)>600:
            raise ValueError("教材加密或过长")
        toc=doc.get_toc()
        for page in doc:
            blocks=[]
            margins=set()
            rect=page.rect
            for block in page.get_text("dict",sort=True,flags=pdf.TEXTFLAGS_DICT & ~pdf.TEXT_PRESERVE_IMAGES)["blocks"]:
                if block["type"]!=0:
                    continue
                spans=[span for line in block["lines"] for span in line["spans"]]
                text="\n".join("".join(span["text"] for span in line["spans"]) for line in block["lines"]).strip()
                if not text or not spans:
                    continue
                box=pdf.Rect(block["bbox"])*page.rotation_matrix
                edge=box.y1<=rect.height*.1 or box.y0>=rect.height*.9
                label=re.sub(r"\d+","#",text) if edge else ""
                if label:
                    margins.add(label)
                blocks.append((text,label,max(span["size"] for span in spans),box,rect))
            pages.append(blocks)
            repeats.update(margins)
        sizes=[size for blocks in pages for _,_,size,_,_ in blocks]
        typical=median(sizes) if sizes else 12
        for number,blocks in enumerate(pages,1):
            for level,title,index in toc:
                if index==number:
                    path=path[:level-1]+[title]
                    tree.append(dict(level=level,title=title,page=index))
            previous=None
            for text,label,size,box,rect in blocks:
                if label and (text.isdigit() or repeats[label]>=max(2,math.ceil(.3*len(pages)))):
                    continue
                text=re.sub(r"(?<=[a-zA-Z])-\s+(?=[a-z])","",text)
                line=text.splitlines()[0]
                heading=len(line)<110 and (size>typical*1.23 or
                    re.match(r"^(chapter\s+[\dIVX]+|\d+(?:\.\d+)+)\b",line,re.I))
                if not toc and heading:
                    path=[line]
                    tree.append(dict(level=1,title=line,page=number))
                text=" ".join(text.split())
                if previous and not heading and 0<=box.y0-previous.y1<6 and abs(box.x0-previous.x0)<5 and len(rows[-1]["quote"])<220 and not rows[-1]["quote"].endswith((".","!","?")):
                    text=re.sub(r"(?<=[a-zA-Z])- (?=[a-z])","",rows.pop()["quote"]+" "+text)
                    box=previous|box
                rows.append(dict(page=number,chapter=" / ".join(path) or "正文",quote=text,
                    bbox=[box.x0/rect.width,box.y0/rect.height,box.width/rect.width,box.height/rect.height]))
                previous=None if heading else box
    if not rows:
        raise ValueError("没有可提取文字")
    return dict(tree=tree,rows=rows)

# 自编英文短教材，不引入真实署名或外部教材版权内容。
def sample():
    doc=pdf.open()
    toc=[]
    for index,(title,items) in enumerate([
        ("CPU Scheduling",[
        ("First In, First Out","FIFO runs jobs in arrival order. A long job can delay shorter jobs behind it."),
        ("Preemption","The scheduler can interrupt a running process and give another process the CPU."),
        ("Round Robin","Round Robin gives each ready process a fixed time slice. When its quantum expires, an unfinished process returns to the tail of the ready queue.")]),
        ("Virtual Memory",[
        ("Paging","Paging divides virtual memory into fixed-size pages and physical memory into frames."),
        ("Page Fault","A page fault can occur when a referenced page is absent from physical memory."),
        ("Page Table","A page table maps virtual page numbers to physical frame numbers.")])],1):
        page=doc.new_page(width=510,height=655)
        toc.append([1,title,index])
        ink=(.09,.16,.27)
        page.insert_text((42,46),"SYSTEMS    /    FIELD NOTES                                        UNIT    0"+str(index),fontsize=10,color=(0,.45,.41))
        page.insert_text((42,104),title,fontname="hebo",fontsize=31,color=ink)
        page.draw_line((42,126),(468,126),color=ink)
        for pos,(heading,body) in enumerate(items):
            top=170+pos*140
            page.insert_textbox((42,top,470,top+124),heading+"\n"+body,fontsize=16,fontname="tiro",lineheight=1.35,color=ink)
        page.insert_text((42,614),f"KNOWANCHOR    /    SAMPLE READER                                            {index:02}",fontsize=10)
    doc.set_toc(toc)
    return doc.tobytes()
