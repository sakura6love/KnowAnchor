import os
from pathlib import Path

# 默认仅本地处理。只有明确配置模型与专用密钥才允许传输文本。
ROOT = Path(__file__).resolve().parents[2]
from dotenv import load_dotenv
load_dotenv(ROOT/".env")
DATA = Path(os.getenv("KA_DATA", ROOT/"data"/"runtime"))
DATA.mkdir(parents=True, exist_ok=True)
KEY = os.getenv("KA_KEY","").strip()
URL = os.getenv("KA_URL", "https://api.openai.com/v1").rstrip("/")
MODEL = os.getenv("KA_EMBED") if KEY else None
CHAT = os.getenv("KA_LLM") if KEY else None
TIMEOUT = float(os.getenv("KA_TIMEOUT","20"))
ENABLE_THINKING = os.getenv("KA_ENABLE_THINKING", "false").lower() == "true"
# 语音转写模型（复用 KA_URL / KA_KEY；未配置密钥时不可用）。
ASR_MODEL = os.getenv("KA_ASR_MODEL", "FunAudioLLM/SenseVoiceSmall")

# 运行模式：区分“已配置未调用”“最近调用成功”“最近调用失败降级”“纯本地”。
REMOTE_CONFIGURED = bool(KEY and (MODEL or CHAT))
MODE = "REMOTE_READY" if REMOTE_CONFIGURED else "LOCAL_FALLBACK"
LAST_ERROR = ""

def set_mode(mode, error=None):
    """记录最近一次运行模式；REMOTE_ERROR 时保留脱敏摘要（不含密钥）。"""
    global MODE, LAST_ERROR
    MODE = mode
    if mode == "REMOTE_ERROR":
        LAST_ERROR = (error or LAST_ERROR or "远程调用失败，已降级本地")[:200]
    else:
        LAST_ERROR = ""

def number(key,default):
    value=float(os.getenv(key,default))
    if not 0<=value<=1:
        raise ValueError(key)
    return value

WEIGHTS=[number(key,value) for key,value in zip(
    "ALPHA BETA GAMMA DELTA EPSILON".split(),(.76,.08,.05,.03,.08))]
MIN_CONFIRM_SCORE=number("MIN_CONFIRM_SCORE",.47)
MIN_SINGLE_SCORE=number("MIN_SINGLE_SCORE",.54)
MIN_MARGIN=number("MIN_MARGIN",.065)
MIN_MATCH=number("MIN_MATCH",.16)
WINDOW=max(2,int(os.getenv("WINDOW",5)))
DECAY=number("DECAY",.75)
JUMP_MARGIN=number("JUMP_MARGIN",.18)
JUMP_SCORE=number("JUMP_SCORE",.65)
DENSE_WEIGHT=number("DENSE_WEIGHT",.75)
