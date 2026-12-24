import json
import re
from contextlib import asynccontextmanager
from uuid import uuid4
from fastapi import FastAPI, Form, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from . import config, db
from .core import pdf_parser,sync_queue,asr_service
from .schemas import Event, Alias, Result

MEDIA_EXT={"image/png":"png","image/jpeg":"jpg","image/webp":"webp",
           "audio/webm":"webm","audio/mp4":"m4a","audio/ogg":"ogg","audio/wav":"wav","audio/mpeg":"mp3"}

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
            if not event.text:
                raise HTTPException(422,"音频未识别到有效文字")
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
    return item

@app.get("/api/media/{key}")
def media(key:str):
    import re
    if not re.fullmatch(r"[a-f0-9]{32}\.(png|jpg|webp|webm|m4a|ogg|wav|mp3)",key):
        raise HTTPException(404)
    return FileResponse(config.DATA/key,headers={"X-Content-Type-Options":"nosniff"})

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

dist=config.ROOT/"frontend/dist"
if dist.exists():
    app.mount("/",StaticFiles(directory=dist,html=True))
