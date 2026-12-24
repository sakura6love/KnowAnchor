from typing import Literal
from pydantic import BaseModel, Field

# 客户端只上传事实，锚点与证据状态均由服务端计算。
class Event(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    kind: Literal["text","question","audio","photo","mark"]
    text: str = Field(default="", max_length=2000)
    time: int = Field(ge=0, le=9999999999999)
    session: str = Field(default="default",max_length=80)
    is_confused: bool = False
    # 客户端在“没听懂”时指向刚才那条课堂原话；服务端会校验它确实存在、同课程、在时间窗内。
    context_event_id: str = Field(default="", max_length=64)

class Alias(BaseModel):
    phrase: str = Field(min_length=2,max_length=64)
    term: str = Field(min_length=2,max_length=100)
    context_hint: str = Field(default="",max_length=300)
    chapter: str

class Result(BaseModel):
    status: Literal["confirmed","pending","unmatched"]
    relation: str
    sources: list[str]
    reason: str
    candidates: list[dict]
    # 运行模式四态：本地回退 / 已配置未调用 / 最近调用成功 / 最近调用失败降级。
    mode: Literal["LOCAL_FALLBACK","REMOTE_READY","REMOTE_AI","REMOTE_ERROR"]
    semantic_relation: str
    evidence_source: str
    confidence_level: str
    ui_status: str
    selected_candidate_index: int
    canonical_concept: str
    reranked: bool=False
    chapter_jump: bool=False
    chapter_prior: dict={}
    backfill_update: dict | None=None
    backfill: str = ""
    # v2.0：易混概念（contrast 边）与来源标签（doc_role / 位置）
    confusable_concepts: list[str] = []
    doc_role: str = ""
    source_label: str = ""

class LiveChunk(BaseModel):
    """手机端实时音频分块；id 用于断网重传幂等。"""
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    time: int = Field(ge=0, le=9999999999999)
    session: str = Field(default="default", max_length=80)
    seq: int = Field(default=0, ge=0, le=1000000)
    duration_ms: int = Field(default=0, ge=0, le=60000)


class LiveText(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    time: int = Field(ge=0, le=9999999999999)
    session: str = Field(default="default", max_length=80)
    text: str = Field(min_length=1, max_length=2000)
