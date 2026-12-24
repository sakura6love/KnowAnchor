"""多格式统一解析：PDF / PPTX / DOCX / MD / TXT / CSV。

统一输出与既有 pdf_parser 兼容的 book 结构：
    dict(file_type, page_count, is_scanned, tree=[{level,title,page}], rows=[
        {page, chapter, quote, bbox, heading_path, speaker_notes, parent_text, doc_role}])
"""
import csv
import io
import re
from pathlib import Path

import pymupdf as pdf

from . import pdf_parser
from .retriever import words

WHITELIST = {".pdf", ".pptx", ".docx", ".md", ".txt", ".csv"}


def _row(page, chapter, quote, doc_role, heading_path="", speaker_notes="", bbox=None):
    quote = " ".join((quote or "").split())
    return dict(page=page, chapter=chapter or "正文", quote=quote,
                bbox=bbox or [0.0, 0.0, 1.0, 1.0], heading_path=heading_path or chapter or "正文",
                speaker_notes=speaker_notes or "", parent_text=quote, doc_role=doc_role)


def _pdf(path):
    raw = Path(path).read_bytes()
    book = pdf_parser.parse(raw)  # 抛出 ValueError 表示无可提取文字
    pages = []
    with pdf.open(stream=raw, filetype="pdf") as doc:
        page_count = len(doc)
        for page in doc:
            pages.append(len(page.get_text("text").strip()))
    blank = sum(1 for n in pages if n < 10)
    is_scanned = bool(pages) and blank / len(pages) > 0.7
    rows = []
    for row in book["rows"]:
        rows.append(_row(row["page"], row["chapter"], row["quote"], "textbook",
                         heading_path=row["chapter"], bbox=row.get("bbox")))
    return dict(file_type="pdf", page_count=page_count, is_scanned=is_scanned,
                tree=book.get("tree", []), rows=rows)


def _pptx(path, doc_role):
    from pptx import Presentation
    prs = Presentation(str(path))
    rows, tree = [], []
    for index, slide in enumerate(prs.slides, 1):
        title = ""
        bullets = []
        tables = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.has_text_frame:
                if shape == slide.shapes.title:
                    title = (shape.text_frame.text or "").strip()
                    continue
                for para in shape.text_frame.paragraphs:
                    text = (para.text or "").strip()
                    if text:
                        bullets.append(("　" * max(0, para.level)) + text)
            if getattr(shape, "has_table", False) and shape.has_table:
                header = [cell.text.strip() for cell in shape.table.rows[0].cells]
                tables.append("| " + " | ".join(header) + " |")
                tables.append("|" + "---|" * len(header))
                for r in list(shape.table.rows)[1:]:
                    tables.append("| " + " | ".join(cell.text.strip() for cell in r.cells) + " |")
        notes = ""
        try:
            if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
                notes = (slide.notes_slide.notes_text_frame.text or "").strip()
        except Exception:
            notes = ""
        heading = title or f"Slide {index}"
        body = "\n".join(bullets + tables)
        quote = (heading + "\n" + body).strip()
        if not quote:
            continue
        rows.append(_row(index, heading, quote, doc_role, heading_path=heading, speaker_notes=notes))
        tree.append(dict(level=1, title=heading, page=index))
    if not rows:
        raise ValueError("PPTX 没有可提取文字")
    return dict(file_type="pptx", page_count=len(prs.slides), is_scanned=False, tree=tree, rows=rows)


def _docx(path):
    from docx import Document
    document = Document(str(path))
    rows, tree, stack, page = [], [], [], 0
    body = document.element.body
    # 按文档顺序遍历段落与表格
    for child in body.iterchildren():
        tag = child.tag.split('}')[-1]
        if tag == 'p':
            from docx.text.paragraph import Paragraph
            para = Paragraph(child, document)
            text = (para.text or "").strip()
            style = (para.style.name if para.style else "") or ""
            m = re.match(r"Heading\s*([1-6])", style, re.I)
            if m:
                level = int(m.group(1))
                stack = stack[:level - 1] + [text]
                if text:
                    tree.append(dict(level=level, title=text, page=page + 1))
                continue
            if not text:
                continue
            page += 1
            heading = " / ".join(stack) or "正文"
            rows.append(_row(page, heading, text, "textbook", heading_path=heading))
        elif tag == 'tbl':
            from docx.table import Table
            table = Table(child, document)
            lines = []
            for r_index, r in enumerate(table.rows):
                lines.append("| " + " | ".join(cell.text.strip() for cell in r.cells) + " |")
                if r_index == 0:
                    lines.append("|" + "---|" * len(r.cells))
            page += 1
            heading = " / ".join(stack) or "表格"
            rows.append(_row(page, heading, "\n".join(lines), "textbook", heading_path=heading))
    if not rows:
        raise ValueError("DOCX 没有可提取文字")
    return dict(file_type="docx", page_count=page, is_scanned=False, tree=tree, rows=rows)


def _text(path, doc_role, ext):
    content = Path(path).read_text(encoding="utf-8", errors="ignore")
    rows, tree, stack, page = [], [], [], 0
    if ext == ".md":
        blocks = re.split(r"\n\s*\n", content)
        for block in blocks:
            block = block.strip()
            if not block:
                continue
            m = re.match(r"^(#{1,6})\s+(.*)", block)
            if m:
                level = len(m.group(1))
                title = m.group(2).strip()
                stack = stack[:level - 1] + [title]
                tree.append(dict(level=level, title=title, page=page + 1))
                continue
            page += 1
            heading = " / ".join(stack) or Path(path).stem
            rows.append(_row(page, heading, block, doc_role, heading_path=heading))
    else:
        for line in content.splitlines():
            line = line.strip()
            if not line:
                continue
            page += 1
            rows.append(_row(page, Path(path).stem, line, doc_role, heading_path=Path(path).stem))
    if not rows:
        raise ValueError("文本没有可提取内容")
    return dict(file_type=ext.lstrip("."), page_count=page, is_scanned=False, tree=tree, rows=rows)


def _csv(path, doc_role):
    rows, page = [], 0
    with Path(path).open(encoding="utf-8", errors="ignore", newline="") as handle:
        reader = list(csv.reader(handle))
    if not reader:
        raise ValueError("CSV 为空")
    header = reader[0]
    for record in reader[1:]:
        page += 1
        if doc_role == "glossary" and len(record) >= 2:
            quote = f"{record[0].strip()} — {record[1].strip()}"
        else:
            quote = "　".join(f"{header[i]}:{cell}" for i, cell in enumerate(record) if i < len(header))
        rows.append(_row(page, "glossary" if doc_role == "glossary" else "数据", quote, doc_role,
                         heading_path="glossary"))
    if not rows:
        raise ValueError("CSV 没有可提取内容")
    return dict(file_type="csv", page_count=page, is_scanned=False, tree=[], rows=rows)


def parse_file(path, filename, doc_role="textbook"):
    ext = Path(filename).suffix.lower()
    if ext not in WHITELIST:
        raise ValueError(f"不支持的格式 {ext}")
    if ext == ".pdf":
        book = _pdf(path)
        for row in book["rows"]:
            row["doc_role"] = doc_role
        return book
    if ext == ".pptx":
        return _pptx(path, doc_role)
    if ext == ".docx":
        return _docx(path)
    if ext in (".md", ".txt"):
        return _text(path, doc_role, ext)
    return _csv(path, doc_role)


def tokens_of(text):
    return words(text or "")
