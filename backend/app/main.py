import hashlib
import json
import re
import threading
from pathlib import Path
from contextlib import asynccontextmanager
from uuid import uuid4
from fastapi import FastAPI, Form, UploadFile, HTTPException, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from . import config, db
from .core import pdf_parser,sync_queue,asr_service,doc_parser,concept_graph,live_service
from .schemas import Event, Alias, Result, LiveChunk, LiveText

MEDIA_EXT={"image/png":"png","image/jpeg":"jpg","image/webp":"webp",
           "audio/webm":"webm","audio/mp4":"m4a","audio/ogg":"ogg","audio/wav":"wav","audio/mpeg":"mp3"}

CONFUSION_CONTEXT_WINDOW_MS = 180_000


def _confusion_snapshot(conn, cid: int, event: Event) -> dict:
    """把“没听懂”落到最近一条已有对齐结果的课堂原话上，而不是只保存一个孤立按钮。

    疑问是学习线索，不是知识证据：这里只复制当时已经产生的候选与状态快照，
    不重新判定、不把待确认候选项升级成原文。找不到合格上下文就保留原始疑问文本。
    """
    raw = (event.text or "").strip()
    context = None
    source = ""
    stored_rows = [json.loads(r[0]) for r in conn.execute(
        "SELECT payload FROM events WHERE course=?", (cid,)).fetchall()]
    if event.context_event_id:
        linked = next((r for r in stored_rows if r.get("id") == event.context_event_id), None)
        if linked and linked.get("kind") in ("text", "audio") and linked.get("result"):
            delta = event.time - int(linked.get("time") or 0)
            if 0 <= delta <= CONFUSION_CONTEXT_WINDOW_MS:
                context, source = linked, "explicit"
    if context is None:
        eligible = [r for r in stored_rows
                    if r.get("id") != event.id
                    and r.get("kind") in ("text", "audio")
                    and r.get("result")
                    and r.get("session") == event.session
                    and 0 <= event.time - int(r.get("time") or 0) <= CONFUSION_CONTEXT_WINDOW_MS]
        if eligible:
            context, source = max(eligible, key=lambda r: int(r.get("time") or 0)), "same_session"
    generic = raw in ("", "没听懂", "没听懂 · 待回顾") or raw.startswith("没听懂 · ")
    text = (context.get("text") or "") if context else ""
    if not context:
        # 兼容旧桌面端发送的“没听懂 · <原话>”。
        stripped = raw.split("·", 1)[1].strip() if "·" in raw else ""
        text = stripped if generic and stripped and stripped != "待回顾" else ("" if generic else raw)
    result = (context.get("result") or {}) if context else {}
    status = result.get("status")
    return dict(
        text=text,
        question=raw,
        candidates=(result.get("candidates") or [])[:2] if status in ("confirmed", "pending") else [],
        mode=result.get("mode"),
        status=status,
        context_event_id=(context or {}).get("id", ""),
        context_time=(context or {}).get("time"),
        context_source=source,
    )

def create(conn,name,raw):
    from .core.retriever import prepare
    book=pdf_parser.parse(raw)
    prepare(book)
    course=conn.execute("INSERT INTO courses(name,book) VALUES(?,?)",(name,json.dumps(book))).lastrowid
    (config.DATA/f"{course}.pdf").write_bytes(raw)
    return course

@asynccontextmanager
async def lifespan(app):
    db.init()
    with db.database() as conn:
        if not conn.execute("SELECT 1 FROM courses").fetchone():
            create(conn,"操作系统 · 示例课",pdf_parser.sample())
    yield

app=FastAPI(title="知锚",lifespan=lifespan)
# 允许 Capacitor WebView（https://localhost / http://localhost）及局域网调试访问；生产建议配合 HTTPS。
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"], allow_credentials=False)

@app.middleware("http")
async def allow_private_network(request, call_next):
    """解决新版 Android Chrome WebView 的 Private Network Access 拦截：
    对携带 Access-Control-Request-Private-Network 的 OPTIONS 预检直接返回 204 并附完整 CORS 头，
    其余响应也补 Access-Control-Allow-Private-Network。"""
    if request.method == "OPTIONS" and request.headers.get("access-control-request-private-network"):
        from starlette.responses import Response
        origin = request.headers.get("origin", "*")
        requested_headers = request.headers.get("access-control-request-headers", "*")
        return Response(status_code=204, headers={
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": requested_headers,
            "Access-Control-Allow-Private-Network": "true",
            "Access-Control-Max-Age": "600",
            "Vary": "Origin",
        })
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response

RELEASES=config.ROOT/"data"/"releases"

@app.get("/api/app/version")
def app_version():
    path=RELEASES/"latest.json"
    if not path.exists():
        return dict(available=False)
    try:
        info=json.loads(path.read_text(encoding="utf8"))
    except (ValueError,OSError):
        return dict(available=False)
    apk_name=str(info.get("apk_file") or "")
    result=dict(info)
    result["available"]=bool(apk_name) and (RELEASES/apk_name).exists()
    result["apk_url"]=("/api/app/releases/"+apk_name) if apk_name else ""
    return result

@app.get("/api/app/releases/{name}")
def app_release(name:str):
    if not re.fullmatch(r"[A-Za-z0-9._-]+\.apk",name):
        raise HTTPException(404)
    path=RELEASES/name
    if not path.exists():
        raise HTTPException(404)
    return FileResponse(path,media_type="application/vnd.android.package-archive",filename=name)

def get_book(conn,cid):
    row=conn.execute("SELECT book FROM courses WHERE id=?",(cid,)).fetchone()
    if not row:
        raise HTTPException(404,"课程不存在")
    return json.loads(row["book"])

def ensure_session(conn,course):
    """确保每门课有一个活动课次（兼容旧 events）。"""
    row=conn.execute("SELECT id FROM sessions WHERE course_id=? AND status='active' ORDER BY id DESC LIMIT 1",
                     (course,)).fetchone()
    if row:
        return row["id"]
    cur=conn.execute("INSERT INTO sessions(course_id,title,started_at,status,summary_json) "
                     "VALUES(?,?,CURRENT_TIMESTAMP,'active','{}')",(course,"默认课次"))
    return cur.lastrowid

@app.get("/api/health")
def health():
    configured=bool(config.KEY and (config.MODEL or config.CHAT))
    return dict(mode=config.MODE,configured=configured,last_error=config.LAST_ERROR,
                asr=bool(config.KEY and config.ASR_MODEL),
                scope="last completed alignment since startup")

@app.get("/api/courses")
def courses():
    with db.database() as conn:
        return dict(courses=[dict(row) for row in conn.execute("SELECT id,name FROM courses")],
            mode=config.MODE,
            demo=json.loads((config.ROOT/"data/sample_demo.json").read_text(encoding="utf8"))["lines"])

@app.post("/api/courses")
def upload(file:UploadFile,name:str=Form(min_length=1,max_length=60)):
    raw=file.file.read(30_000_001)
    if len(raw)>30_000_000:
        raise HTTPException(413,"文件超过 30 MB")
    with db.database() as conn:
        try:
            return create(conn,name,raw)
        except (ValueError,RuntimeError):
            raise HTTPException(422,"无法解析，请上传未加密、含文字的 PDF（最多 600 页）") from None

@app.get("/api/{cid}/book")
def pdf(cid:int):
    return FileResponse(config.DATA/f"{cid}.pdf",media_type="application/pdf")

@app.get("/api/{cid}/state")
def state(cid:int):
    with db.database() as conn:
        book=get_book(conn,cid)
        return dict(tree=book["tree"],chapters=list(dict.fromkeys(row["chapter"] for row in book["rows"])),
            events=db.entries(conn,cid),aliases=db.memory(conn,cid))

@app.post("/api/{cid}/events")
def receive(cid:int,payload:str=Form(),file:UploadFile|None=None):
    try:
        event=Event.model_validate_json(payload)
    except ValidationError:
        raise HTTPException(422,"事件格式无效")
    # ① 短事务幂等占位：已存在（完成/处理中）直接返回，严禁重复落盘或再次调用 ASR
    with db.database() as conn:
        existing=conn.execute("SELECT payload FROM events WHERE course=? AND id=?",(cid,event.id)).fetchone()
        if existing:
            return json.loads(existing[0])
        book=get_book(conn,cid)
        state_name="processing" if event.kind in ("text","audio") else "offline_draft"
        item=dict(**event.model_dump(),state=state_name,revision=1,media="",result=None)
        conn.execute("INSERT OR IGNORE INTO events VALUES(?,?,?,?)",(cid,event.id,event.time,json.dumps(item)))
    # ② 保存音频/图片文件（文件 IO，非数据库事务）
    media=""
    audio=None
    audio_name="audio.webm"
    audio_ctype="audio/webm"
    saved_key=""
    try:
        if event.kind in ("audio","photo"):
            ctype=(file.content_type or "").split(";")[0] if file else None
            ext=MEDIA_EXT.get(ctype)
            if not ext:
                raise HTTPException(422,"不支持的媒体类型")
            if event.kind=="audio" and not asr_service.available():
                raise HTTPException(503,"未配置语音转写：请在 .env 设置 KA_KEY 与 KA_ASR_MODEL")
            raw=file.file.read(50_000_001)
            if not raw or len(raw)>50_000_000:
                raise HTTPException(413,"附件为空或超过 50 MB")
            saved_key=uuid4().hex+"."+ext
            (config.DATA/saved_key).write_bytes(raw)
            media="/api/media/"+saved_key
            if event.kind=="audio":
                audio=raw; audio_name=saved_key; audio_ctype=ctype
        # ③ 事务外调用 ASR 转写
        if event.kind=="audio":
            try:
                event.text=asr_service.transcribe(audio,audio_name,audio_ctype)
            except HTTPException:
                raise
            except Exception as exc:
                raise HTTPException(502,"语音转写失败，请稍后重试") from exc
            if not event.text or live_service.transcript_noise(event.text):
                raise HTTPException(422,"音频未识别到有效课堂内容")
        if event.kind=="text" and not event.text:
            raise HTTPException(422,"请输入课堂原话")
    except HTTPException:
        # 失败：清理刚写入的无用音频文件与占位行，绝不留孤儿文件；同 id 可重试
        if saved_key:
            try:
                (config.DATA/saved_key).unlink(missing_ok=True)
            except OSError:
                pass
        with db.database() as conn:
            conn.execute("DELETE FROM events WHERE course=? AND id=?",(cid,event.id))
        raise
    # 快照：历史与习惯记忆（短读事务）
    with db.database() as conn:
        history=[row for row in db.entries(conn,cid) if row.get("result") and row["kind"] in ("text","audio")
                 and row.get("session")==event.session and row["time"]<=event.time and row["id"]!=event.id]
        aliases=db.memory(conn,cid)
    # 携带媒体与（可能的）转写文本
    item.update(event.model_dump()); item["media"]=media
    # ④ 事务外检索 / LLM 核验 / 后文回填
    with db.raw_connection() as rconn:
        item,backfills=sync_queue.refine(book,event,dict(item=item,history=history,aliases=aliases),cid,rconn)
    # ⑤ 短事务写回转写文本与精校结果
    with db.database() as conn:
        sync_queue.finalize(conn,cid,item,backfills)
        # 疑问诊所：没听懂 / 疑问 / mark 事件生成快照
        if event.kind=="mark" or event.is_confused or (event.kind=="question" and "没听懂" in (event.text or "")):
            sid=ensure_session(conn,cid)
            snapshot=_confusion_snapshot(conn,cid,event)
            conn.execute(
                "INSERT INTO confusion_items(course_id,session_id,utterance_id,created_at,context_snapshot_json,"
                "board_media,audio_media) VALUES(?,?,?,CURRENT_TIMESTAMP,?,?,?)",
                (cid,sid,event.id,json.dumps(snapshot,ensure_ascii=False),
                 item.get("media") if event.kind=="photo" else "",
                 item.get("media") if event.kind=="audio" else ""))
    return item

@app.delete("/api/{cid}/events/{eid}")
def remove_event(cid:int,eid:str):
    """删除一条课堂记录：同步撤销它触发的后文回填、疑问快照、术语命中计数与专属媒体。"""
    media=""
    reverted=[]
    with db.database() as conn:
        row=conn.execute("SELECT payload FROM events WHERE course=? AND id=?",(cid,eid)).fetchone()
        if not row:
            raise HTTPException(404,"记录不存在或已删除")
        item=json.loads(row[0])
        media=item.get("media") or ""
        result=item.get("result") or {}
        candidates=result.get("candidates") or []
        hit=candidates[0] if candidates else {}
        for aid in hit.get("alias_ids") or []:
            conn.execute("UPDATE aliases SET hit_count=MAX(hit_count-1,0) WHERE id=? AND course=?",(aid,cid))
        # 被它回填成“已确认”的旧记录退回原判定，不能让已删内容继续当证据。
        for old_id,payload in conn.execute("SELECT id,payload FROM events WHERE course=?",(cid,)).fetchall():
            if old_id==eid:
                continue
            old=json.loads(payload)
            old_result=old.get("result") or {}
            if old_result.get("backfill")==eid and old.get("original"):
                old["result"]=old["original"]
                old.pop("original",None)
                old["revision"]=max(1,int(old.get("revision") or 1)-1)
                conn.execute("UPDATE events SET payload=? WHERE course=? AND id=?",
                             (json.dumps(old,ensure_ascii=False),cid,old_id))
                conn.execute("UPDATE confusion_items SET resolved_by_backfill=0 WHERE course_id=? AND utterance_id=?",(cid,old_id))
                reverted.append(old_id)
        conn.execute("DELETE FROM confusion_items WHERE course_id=? AND utterance_id=?",(cid,eid))
        conn.execute("DELETE FROM events WHERE course=? AND id=?",(cid,eid))
    if media:
        key=media.rsplit("/",1)[-1]
        with db.database() as conn:
            still=conn.execute("SELECT 1 FROM confusion_items WHERE board_media=? OR audio_media=? LIMIT 1",(media,media)).fetchone()
        # 只删除 events 自己生成、位于数据目录内的媒体文件；共享引用存在时保留。
        import re as _re
        if not still and _re.fullmatch(r"[a-f0-9]{32}\.(png|jpg|webp|webm|m4a|ogg|wav|mp3)",key):
            try:
                (config.DATA/key).unlink(missing_ok=True)
            except OSError:
                pass
    return {"deleted":eid,"reverted":reverted}

@app.get("/api/media/{key}")
def media(key:str):
    import re
    if not re.fullmatch(r"[a-f0-9]{32}\.(png|jpg|webp|webm|m4a|ogg|wav|mp3)",key):
        raise HTTPException(404)
    return FileResponse(config.DATA/key,headers={"X-Content-Type-Options":"nosniff"})

@app.post("/api/{cid}/live-text")
def live_text(cid:int,payload:dict=Body(...)):
    """实时文本入口：与语音分块共用一条“一次 LLM 产出译文+对齐”管道。"""
    try:
        chunk=LiveText.model_validate(payload)
    except ValidationError:
        raise HTTPException(422,"实时文本格式无效")
    if not live_service.course_exists(cid):
        raise HTTPException(404,"课程不存在")
    existing=live_service.get_existing(cid,chunk.id)
    if existing:
        return {"event":existing}
    try:
        item=live_service.process_text(cid,chunk)
    except LookupError:
        raise HTTPException(404,"课程不存在")
    except ValueError as exc:
        raise HTTPException(422,str(exc))
    except Exception as exc:
        raise HTTPException(502,"实时对齐失败，请稍后重试") from exc
    return {"event":item}


@app.post("/api/{cid}/live-chunk")
def live_chunk(cid:int,payload:str=Form(),file:UploadFile|None=None):
    """手机端 VAD 切出的 2.5~6s 音频分块：幂等落盘 → ASR(并发1) → 单次LLM → 入库/回填。

    成功返回 {"event": item}；静音/无有效文字返回 {"skipped": true}（不生成事件）。
    瞬时失败返回 5xx，客户端保留 IndexedDB 草稿并稍后重试；同 id 重传不会重复计算。
    """
    try:
        chunk=LiveChunk.model_validate_json(payload)
    except ValidationError:
        raise HTTPException(422,"音频分块格式无效")
    if not live_service.course_exists(cid):
        raise HTTPException(404,"课程不存在")
    existing=live_service.get_existing(cid,chunk.id)
    if existing:
        return {"event":existing}
    if file is None:
        raise HTTPException(422,"缺少音频分块")
    if not asr_service.available():
        raise HTTPException(503,"未配置语音转写：请在 .env 设置 KA_KEY 与 KA_ASR_MODEL")
    ctype=(file.content_type or "").split(";")[0].strip().lower()
    ext=MEDIA_EXT.get(ctype)
    if not ctype.startswith("audio/") or not ext:
        raise HTTPException(415,"不支持的实时音频格式："+ctype)
    raw=file.file.read(live_service.MAX_CHUNK_BYTES+1)
    if not raw:
        raise HTTPException(422,"音频分块为空")
    if len(raw)>live_service.MAX_CHUNK_BYTES:
        raise HTTPException(413,"音频分块超过大小限制")
    key=uuid4().hex+"."+ext
    path=config.DATA/key
    path.write_bytes(raw)
    try:
        item=live_service.process_audio(cid,chunk,raw,filename=key,content_type=ctype,media="/api/media/"+key)
    except Exception as exc:
        path.unlink(missing_ok=True)
        raise HTTPException(502,"实时转写或对齐失败，请稍后重试："+type(exc).__name__) from exc
    if item is None:
        path.unlink(missing_ok=True)
        return {"skipped":True,"reason":"这一分块没有识别到有效语音"}
    return {"event":item}


@app.post("/api/{cid}/aliases")
def remember(cid:int,item:Alias):
    with db.database() as conn:
        if not any((not item.chapter or row["chapter"]==item.chapter) and item.term.lower() in row["quote"].lower()
                   for row in get_book(conn,cid)["rows"]):
            raise HTTPException(422,"目标术语必须出现在所选章节")
        conn.execute("INSERT INTO aliases(course,phrase,term,chapter,context_hint,created_at,updated_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                     (cid,item.phrase,item.term,item.chapter,item.context_hint))
        return db.memory(conn,cid)

@app.delete("/api/{cid}/aliases/{aid}")
def revoke(cid:int,aid:int):
    with db.database() as conn:
        conn.execute("UPDATE aliases SET active=0,revoked_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE active=1 AND course=? AND id=?",(cid,aid))
        return db.memory(conn,cid)

@app.get("/api/schema")
def schema():
    return dict(event=Event.model_json_schema(),result=Result.model_json_schema())

@app.get("/api/benchmark")
def report():
    path=config.DATA/"benchmark.json"
    return json.loads(path.read_text(encoding="utf8")) if path.exists() else None

DOCS_DIR=config.DATA/"docs"
DOCS_DIR.mkdir(parents=True,exist_ok=True)

def _fingerprint(conn,course):
    shas=[r["sha256"] for r in conn.execute(
        "SELECT sha256 FROM documents WHERE course_id=? AND sha256 IS NOT NULL",(course,))]
    if not shas:
        row=conn.execute("SELECT book FROM courses WHERE id=?",(course,)).fetchone()
        return hashlib.sha1((row["book"] if row else "").encode()).hexdigest()[:16]
    return hashlib.sha1("|".join(sorted(shas)).encode()).hexdigest()[:16]

def _job(cid,doc_id,job_id,stage,pct,status,error=""):
    with db.database() as conn:
        conn.execute("UPDATE jobs SET stage=?,progress_pct=?,status=?,error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                     (stage,pct,status,error,job_id))

def _process_document(cid,doc_id,job_id,path,filename,doc_role):
    import os
    try:
        _job(cid,doc_id,job_id,"parsing",10,"running")
        book=doc_parser.parse_file(path,filename,doc_role)
        rows=book["rows"]
        with db.database() as conn:
            conn.execute("DELETE FROM doc_chunks WHERE doc_id=?",(doc_id,))
            for row in rows:
                conn.execute("INSERT INTO doc_chunks(course_id,doc_id,doc_role,page_or_slide,heading_path,text,"
                    "normalized_text,speaker_notes,bboxes_json,parent_text,tokens_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (cid,doc_id,doc_role,str(row["page"]),row.get("heading_path",""),row["quote"],
                     row["quote"].lower(),row.get("speaker_notes",""),json.dumps(row.get("bbox",[])),
                     row.get("parent_text",row["quote"]),json.dumps(doc_parser.tokens_of(row["quote"]),ensure_ascii=False)))
            conn.execute("UPDATE documents SET page_count=?,is_scanned=?,status='parsed' WHERE id=?",
                         (book["page_count"],int(book["is_scanned"]),doc_id))
        _job(cid,doc_id,job_id,"embedding",50,"running")
        meta=dict(embedding="skipped")
        try:
            if config.MODEL and config.KEY and os.getenv("KA_DOC_EMBED","0")=="1":
                from .core.retriever import request
                texts=[r["quote"] for r in rows]
                for start in range(0,len(texts),16):
                    resp=request("/embeddings",{"model":config.MODEL,"input":texts[start:start+16]})
                    vectors=[d["embedding"] for d in resp.get("data",[])]
                    with db.database() as conn:
                        for off,vec in enumerate(vectors):
                            conn.execute("INSERT OR REPLACE INTO chunk_vectors(course_id,chunk_id,model_name,vector_blob)"
                                " VALUES(?,?,?,?)",(cid,f"{doc_id}#{start+off}",config.URL+"|"+config.MODEL,json.dumps(vec)))
                meta["embedding"]="cached"
        except Exception as exc:
            meta["embedding"]="error:"+type(exc).__name__
        _job(cid,doc_id,job_id,"graph",80,"running")
        try:
            with db.database() as conn:
                concept_graph.build_from_chunks(conn,cid)
        except Exception:
            pass
        try:
            with db.database() as conn:
                allchunks=conn.execute("SELECT * FROM doc_chunks WHERE course_id=? ORDER BY doc_id,id",(cid,)).fetchall()
                mirror=[dict(page=i+1,chapter=c["heading_path"] or "正文",quote=c["text"],
                             bbox=json.loads(c["bboxes_json"] or "[0,0,1,1]"),doc_role=c["doc_role"])
                        for i,c in enumerate(allchunks)]
                if mirror:
                    from .core.retriever import prepare
                    mbook=dict(rows=mirror,tree=[])
                    prepare(mbook)
                    conn.execute("UPDATE courses SET book=? WHERE id=?",(json.dumps(mbook),cid))
                conn.execute("UPDATE documents SET status='ready',meta_json=? WHERE id=?",
                             (json.dumps(meta,ensure_ascii=False),doc_id))
        except Exception:
            pass
        _job(cid,doc_id,job_id,"done",100,"success")
    except Exception as exc:
        _job(cid,doc_id,job_id,"failed",100,"failed",type(exc).__name__+": "+str(exc)[:120])
        with db.database() as conn:
            conn.execute("UPDATE documents SET status='failed' WHERE id=?",(doc_id,))
        try:
            os.unlink(path)
        except OSError:
            pass

@app.post("/api/courses/{cid}/documents",status_code=202)
def upload_document(cid:int,file:UploadFile,doc_role:str=Form("textbook")):
    ext=Path(file.filename or "").suffix.lower()
    if ext in (".ppt",".doc"):
        raise HTTPException(422,"旧版格式暂请另存为 .pptx / .docx 后上传")
    if ext not in doc_parser.WHITELIST:
        raise HTTPException(422,"仅支持 .pdf/.pptx/.docx/.md/.txt/.csv")
    raw=file.file.read(50_000_001)
    if not raw or len(raw)>50_000_000:
        raise HTTPException(413,"附件为空或超过 50MB")
    sha=hashlib.sha256(raw).hexdigest()
    with db.database() as conn:
        get_book(conn,cid)
        dup=conn.execute("SELECT id,status FROM documents WHERE course_id=? AND sha256=?",(cid,sha)).fetchone()
        if dup:
            return dict(status="exists",doc_id=dup["id"],dup_state=dup["status"],
                        message="相同文件已存在，已跳过重复解析与向量化")
        key=uuid4().hex+ext
        path=DOCS_DIR/key
        path.write_bytes(raw)
        cur=conn.execute("INSERT INTO documents(course_id,filename,sha256,file_type,doc_role,storage_path,"
            "preview_pdf_path,page_count,is_scanned,status,meta_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)",
            (cid,file.filename,sha,ext.lstrip('.'),doc_role,str(path),"",0,0,"processing","{}"))
        doc_id=cur.lastrowid
        jc=conn.execute("INSERT INTO jobs(course_id,doc_id,job_type,stage,progress_pct,status,error,created_at,updated_at)"
            " VALUES(?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",(cid,doc_id,"parse","queued",0,"queued",""))
        job_id=jc.lastrowid
    threading.Thread(target=_process_document,args=(cid,doc_id,job_id,str(path),file.filename,doc_role),daemon=True).start()
    return dict(job_id=job_id,doc_id=doc_id,status="queued")

@app.get("/api/courses/{cid}/documents")
def list_documents(cid:int):
    with db.database() as conn:
        return dict(documents=[dict(r) for r in conn.execute(
            "SELECT * FROM documents WHERE course_id=? ORDER BY id DESC",(cid,))])

@app.get("/api/jobs/{job_id}")
def get_job(job_id:int):
    with db.database() as conn:
        row=conn.execute("SELECT * FROM jobs WHERE id=?",(job_id,)).fetchone()
    if not row:
        raise HTTPException(404,"任务不存在")
    return dict(row)

@app.get("/api/courses/{cid}/graph")
def get_graph(cid:int):
    with db.database() as conn:
        get_book(conn,cid)
        payload=concept_graph.graph_payload(conn,cid)
        events=db.entries(conn,cid)
        confusions=conn.execute("SELECT COUNT(*) FROM confusion_items WHERE course_id=?",(cid,)).fetchone()[0]
    confirmed=sum(1 for e in events if (e.get("result") or {}).get("status")=="confirmed")
    pending=sum(1 for e in events if (e.get("result") or {}).get("status")=="pending")
    payload["stats"]=dict(events=len(events),confirmed=confirmed,pending=pending,confusions=confusions)
    return payload

@app.post("/api/courses/{cid}/compare")
def compare(cid:int,payload:dict=Body(...)):
    import os
    from .core.dynamic_aligner import align as align_fn
    from .core.retriever import recall as recall_fn
    text=payload.get("text") or ""
    utterance=payload.get("utterance_id")
    with db.database() as conn:
        book=get_book(conn,cid)
        persisted=None
        if utterance:
            row=conn.execute("SELECT payload FROM events WHERE course=? AND id=?",(cid,utterance)).fetchone()
            if row:
                item=json.loads(row[0]); text=item.get("text") or text; persisted=item.get("result")
            if not text:
                raise HTTPException(404,"未找到该语句")
        fp=_fingerprint(conn,cid)
    th=hashlib.sha1(text.encode("utf8")).hexdigest()[:16]
    modes=["naive_translate","static_rag","knowanchor_full"]
    cached={}
    with db.database() as conn:
        for m in modes:
            r=conn.execute("SELECT payload FROM compare_cache WHERE course_id=? AND mode=? AND text_hash=? AND doc_fingerprint=?",
                           (cid,m,th,fp)).fetchone()
            if r:
                cached[m]=json.loads(r[0])
    if len(cached)==len(modes):
        return dict(course_id=cid,text=text,doc_fingerprint=fp,text_hash=th,cached=True,
                    **{m:cached[m] for m in modes})
    naive=dict(translation="（未配置远程模型，本地回退不做字面直译）",mode="LOCAL_FALLBACK")
    if config.CHAT and config.KEY:
        try:
            from .core.retriever import request
            resp=request("/chat/completions",{"model":config.CHAT,"messages":[
                {"role":"user","content":"仅将下面课堂口语直译为英文，不解释、不加引号："+text}]})
            naive=dict(translation=resp["choices"][0]["message"]["content"],mode="REMOTE_AI")
        except Exception:
            naive=dict(translation="（远程直译失败，本地回退）",mode="LOCAL_FALLBACK")
    top=None
    try:
        items=list(recall_fn(book["rows"],text,"","",[],"full",None,cid,False))
        top=items[0] if items else None
    except Exception:
        top=None
    static=dict(top1=({k:top.get(k) for k in ("chapter","page","quote","chunk_id")} if top else None))
    if persisted is not None:
        full=dict(persisted)
    else:
        try:
            with db.database() as conn:
                aliases=db.memory(conn,cid)
            base="bm25" if os.getenv("KA_COMPARE_OFFLINE","0")=="1" else "full"
            full=align_fn(book["rows"],text,[],aliases,base,None,cid)
        except Exception as exc:
            full=dict(status="unmatched",reason="compare_error:"+type(exc).__name__,mode="LOCAL_FALLBACK",
                      candidates=[],confusable_concepts=[])
    result=dict(naive_translate=naive,static_rag=static,knowanchor_full=full)
    with db.database() as conn:
        for m,v in result.items():
            conn.execute("INSERT OR REPLACE INTO compare_cache(course_id,mode,text_hash,doc_fingerprint,payload,created_at)"
                         " VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)",(cid,m,th,fp,json.dumps(v,ensure_ascii=False)))
    return dict(course_id=cid,text=text,doc_fingerprint=fp,text_hash=th,cached=False,**result)

@app.get("/api/courses/{cid}/sessions")
def list_sessions(cid:int):
    with db.database() as conn:
        return dict(sessions=[dict(r) for r in conn.execute("SELECT * FROM sessions WHERE course_id=? ORDER BY id DESC",(cid,))])

@app.post("/api/courses/{cid}/sessions")
def create_session(cid:int,payload:dict|None=Body(default=None)):
    with db.database() as conn:
        get_book(conn,cid)
        title=((payload or {}).get("title") or "课次")
        cur=conn.execute("INSERT INTO sessions(course_id,title,started_at,status,summary_json)"
                         " VALUES(?,?,CURRENT_TIMESTAMP,'active','{}')",(cid,title))
        return dict(id=cur.lastrowid,title=title,status="active")

@app.post("/api/sessions/{sid}/end")
def end_session(sid:int):
    with db.database() as conn:
        conn.execute("UPDATE sessions SET status='ended',ended_at=CURRENT_TIMESTAMP WHERE id=?",(sid,))
        row=conn.execute("SELECT * FROM sessions WHERE id=?",(sid,)).fetchone()
    if not row:
        raise HTTPException(404,"课次不存在")
    return dict(row)

@app.get("/api/courses/{cid}/confusions")
def list_confusions(cid:int):
    with db.database() as conn:
        return dict(confusions=[dict(r) for r in conn.execute(
            "SELECT * FROM confusion_items WHERE course_id=? ORDER BY id DESC",(cid,))])

@app.patch("/api/confusions/{item_id}")
def patch_confusion(item_id:int,payload:dict|None=Body(default=None)):
    payload=payload or {}
    with db.database() as conn:
        row=conn.execute("SELECT id FROM confusion_items WHERE id=?",(item_id,)).fetchone()
        if not row:
            raise HTTPException(404,"疑问项不存在")
        if "mastered" in payload:
            conn.execute("UPDATE confusion_items SET mastered=? WHERE id=?",(1 if payload["mastered"] else 0,item_id))
        if "note" in payload:
            conn.execute("UPDATE confusion_items SET note=? WHERE id=?",(payload["note"],item_id))
        return dict(conn.execute("SELECT * FROM confusion_items WHERE id=?",(item_id,)).fetchone())

@app.get("/api/evaluation/latest")
def evaluation_latest():
    path=config.ROOT/"reports"/"benchmark_latest.json"
    if not path.exists():
        return dict(available=False)
    try:
        return dict(available=True,**json.loads(path.read_text(encoding="utf8")))
    except (ValueError,OSError):
        return dict(available=False)

dist=config.ROOT/"frontend/dist"
@app.get("/mobile")
@app.get("/mobile/")
def mobile_page():
    """手机浏览器也可直接打开移动端（用于预览/无 APK 时听记）。"""
    page=dist/"index.html"
    if not page.exists():
        raise HTTPException(404,"前端尚未构建")
    return FileResponse(page,media_type="text/html")
if dist.exists():
    app.mount("/",StaticFiles(directory=dist,html=True))
