import { registerPlugin, Capacitor, type PluginListenerHandle } from '@capacitor/core'

/** 原生 AudioRecord 插件（android/.../LiveAudioPlugin.java）的事件与调用签名。 */
export interface NativeLevel { level: number; db: number; speaking?: boolean }
export interface NativeChunk { base64?: string; mime: string; durationMs: number; startedAt: number; seq: number; sampleRate?: number }
export interface NativeState { recording: boolean; reason?: string }
interface LiveAudioPlugin {
  checkPermission(): Promise<{ granted: boolean }>
  requestPermission(): Promise<{ granted: boolean }>
  start(options?: Record<string, never>): Promise<{ sampleRate: number; minSegmentMs?: number; maxSegmentMs?: number; silenceMs?: number }>
  stop(): Promise<{ stopped: boolean }>
  addListener(eventName: string, listener: (data: never) => void): Promise<PluginListenerHandle>
}
const NativeLiveAudio = registerPlugin<LiveAudioPlugin>('LiveAudio')

export interface LiveChunkPayload {
  /** 原生插件给 base64 WAV；浏览器回退直接给 webm/opus Blob。 */
  base64?: string
  blob?: Blob
  mime: string
  durationMs: number
  startedAt: number
  seq: number
}
export interface LiveCaptureCallbacks {
  onLevel: (level: number, db?: number) => void
  onChunk: (chunk: LiveChunkPayload) => void
  onState?: (recording: boolean, reason?: string) => void
  onError?: (message: string) => void
}
export interface LiveCaptureHandle { stop: () => Promise<void>; dispose: () => void }

const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))

function permissionError(): Error {
  const err = new Error('需要麦克风权限')
  err.name = 'MicPermissionError'
  return err
}

async function startNative(cb: LiveCaptureCallbacks): Promise<LiveCaptureHandle> {
  const handles: PluginListenerHandle[] = []
  let finished = false
  const cleanup = () => {
    if (finished) return
    finished = true
    handles.forEach((h) => { void Promise.resolve(h.remove()).catch(() => {}) })
  }
  const onLevel = (data: NativeLevel) => cb.onLevel(clamp01(data.level), Number.isFinite(data.db) ? data.db : undefined)
  const onChunk = (data: NativeChunk) => cb.onChunk({
    base64: data.base64, mime: data.mime || 'audio/wav', durationMs: Math.max(0, data.durationMs || 0),
    startedAt: data.startedAt || Date.now() - Math.max(0, data.durationMs || 0), seq: data.seq || 0,
  })
  const onState = (data: NativeState) => {
    if (data.recording === false) {
      cb.onState?.(false, data.reason)
      cleanup()
    }
  }
  const onError = (data: { message?: string }) => cb.onError?.(data.message || '麦克风采集中断')
  handles.push(await NativeLiveAudio.addListener('level', onLevel as (data: never) => void))
  handles.push(await NativeLiveAudio.addListener('chunk', onChunk as (data: never) => void))
  handles.push(await NativeLiveAudio.addListener('state', onState as (data: never) => void))
  handles.push(await NativeLiveAudio.addListener('error', onError as (data: never) => void))
  try {
    const perm = await NativeLiveAudio.checkPermission()
    if (!perm.granted) {
      const asked = await NativeLiveAudio.requestPermission()
      if (!asked.granted) throw permissionError()
    }
    await NativeLiveAudio.start({})
  } catch (err) {
    cleanup()
    throw err
  }
  return {
    stop: async () => {
      try { await NativeLiveAudio.stop() } catch { /* 已停止时忽略 */ }
    },
    dispose: () => {
      void NativeLiveAudio.stop().catch(() => {})
      cleanup()
    },
  }
}

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

/** 浏览器 / 桌面预览回退：WebAudio 真实音量 + MediaRecorder 分句。真机优先使用原生 AudioRecord。 */
async function startWeb(cb: LiveCaptureCallbacks): Promise<LiveCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) {
    const err = new Error('当前环境不支持麦克风采集，请使用 Android App 或导入音频')
    err.name = 'NotSupportedError'
    throw err
  }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
  } catch (err) {
    const e = err as Error
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') throw permissionError()
    throw e
  }
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  if (!Ctor) {
    stream.getTracks().forEach((t) => t.stop())
    throw new Error('当前环境不支持 WebAudio 音量分析，请使用 Android App')
  }
  const ctx = new Ctor()
  if (ctx.state === 'suspended') { try { await ctx.resume() } catch { /* ignore */ } }
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.3
  const source = ctx.createMediaStreamSource(stream)
  source.connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const mime = pickMime()

  let active = true
  let finished = false
  let disposed = false
  let recorder: MediaRecorder | null = null
  let recorderActive = false
  let chunks: Blob[] = []
  let segStart = 0
  let lastVoice = 0
  let hasSpeech = false
  let voicedFrames = 0
  let seq = 0
  let cutting = false
  let timer = 0
  let noiseFloor = -55
  let resolveStop: (() => void) | null = null

  const finishStop = () => {
    if (finished) return
    finished = true
    if (timer) window.clearInterval(timer)
    timer = 0
    cb.onLevel(0)
    try { source.disconnect() } catch { /* ignore */ }
    try { void ctx.close().catch(() => {}) } catch { /* ignore */ }
    stream.getTracks().forEach((t) => t.stop())
    resolveStop?.()
    resolveStop = null
  }

  const startRecorder = () => {
    if (!active || recorderActive) return
    chunks = []
    segStart = Date.now()
    lastVoice = segStart
    hasSpeech = true
    cutting = false
    let rec: MediaRecorder
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
    } catch (err) {
      cb.onError?.('当前浏览器不支持录音格式：' + (err as Error).message)
      active = false
      finishStop()
      return
    }
    recorder = rec
    recorderActive = true
    rec.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data) }
    rec.onerror = () => cb.onError?.('录音设备出错，请重试')
    rec.onstop = () => {
      const type = rec.mimeType || mime || 'audio/webm'
      const durationMs = Math.max(0, Date.now() - segStart)
      const blob = new Blob(chunks, { type })
      const shouldEmit = blob.size > 0 && durationMs >= 300
      chunks = []
      recorder = null
      recorderActive = false
      if (shouldEmit) {
        cb.onChunk({ blob, mime: type, durationMs, startedAt: segStart, seq: seq++ })
      }
      if (active) {
        hasSpeech = false
        voicedFrames = 0
      } else {
        finishStop()
      }
    }
    try { rec.start(250) } catch (err) {
      recorderActive = false
      recorder = null
      cb.onError?.('录音启动失败：' + (err as Error).message)
      active = false
      finishStop()
    }
  }

  const analyse = () => {
    if (!active) return
    try { analyser.getFloatTimeDomainData(samples) } catch { return }
    let sum = 0
    for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
    const rms = Math.sqrt(sum / samples.length)
    const db = 20 * Math.log10(Math.max(rms, 1e-6))
    cb.onLevel(clamp01((db + 55) / 45), db)
    const now = Date.now()
    if (!hasSpeech) {
      const startTh = Math.max(-42, noiseFloor + 8)
      const voiced = db > startTh
      noiseFloor = Math.max(-70, Math.min(-25, noiseFloor * 0.96 + db * 0.04))
      voicedFrames = voiced ? voicedFrames + 1 : 0
      if (voicedFrames >= 2) {
        voicedFrames = 0
        startRecorder()
      }
      return
    }
    const contTh = Math.max(-48, noiseFloor + 5)
    if (db > contTh) lastVoice = now
    const elapsed = now - segStart
    const silence = now - lastVoice
    if (recorderActive && !cutting && (
      elapsed >= 6000
      || (silence >= 450 && elapsed >= 2500)
      || (silence >= 900 && elapsed >= 1200)
      || silence >= 2500
    )) {
      cutting = true
      try { recorder?.stop() } catch { recorderActive = false; hasSpeech = false }
    }
  }

  timer = window.setInterval(analyse, 60)

  const stop = async () => {
    if (disposed) return
    disposed = true
    active = false
    if (recorder && recorder.state === 'recording') {
      await new Promise<void>((resolve) => {
        resolveStop = resolve
        cutting = true
        try { recorder?.stop() } catch { finishStop() }
        // 极端情况下 onstop 不回调，避免永远等下去。
        window.setTimeout(() => { if (!finished) finishStop() }, 1500)
      })
    } else {
      finishStop()
    }
  }
  return {
    stop,
    dispose: () => { if (!disposed) { active = false; try { recorder?.stop() } catch { /* ignore */ } finishStop() } },
  }
}

/** 统一入口：真机走原生 AudioRecord；浏览器/桌面预览走 WebAudio+MediaRecorder 回退。 */
export async function startLiveCapture(cb: LiveCaptureCallbacks): Promise<LiveCaptureHandle> {
  if (Capacitor.isNativePlatform()) return startNative(cb)
  return startWeb(cb)
}
