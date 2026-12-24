import httpx
from .. import config


def available():
    """是否具备真实转写能力：需要密钥与转写模型。"""
    return bool(config.KEY and config.ASR_MODEL)


def transcribe(data, filename="audio.webm", content_type="audio/webm"):
    """调用硅基流动 /audio/transcriptions（SenseVoice）把短音频转写为中英文本。

    未配置或失败时由调用方捕获并诚实返回提示，绝不伪造转写文本。
    """
    if not available():
        raise RuntimeError("ASR 未配置（需要 KA_KEY 与 KA_ASR_MODEL）")
    if not data:
        return ""
    response=httpx.post(config.URL+"/audio/transcriptions",
        data={"model": config.ASR_MODEL},
        files={"file": (filename, data, content_type or "audio/webm")},
        headers={"Authorization": "Bearer "+config.KEY},
        timeout=config.TIMEOUT, trust_env=False)
    response.raise_for_status()
    payload=response.json()
    text=payload.get("text") if isinstance(payload,dict) else payload
    return (text or "").strip()


def transcription(text="",audio=None,engine=None):
    """兼容旧调用：有音频则走真实转写，否则只做文本规范化。"""
    if audio is not None:
        return transcribe(audio)
    return (text or "").strip()
