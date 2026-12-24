import { useEffect, useRef, useState } from 'react'
import { Mic, Camera, Bookmark, Square, Maximize2, CloudUpload, Settings, FileAudio, Keyboard } from 'lucide-react'
import { type Props, concept } from '../lib/api'
import { Waiting } from '../components/UI'

type Extra = { asr?: boolean; onSettings?: () => void; onShot?: () => void }

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  const list = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
  for (const mime of list) {
    if (MediaRecorder.isTypeSupported(mime)) return mime
  }
  return ''
}

export function MobileCapture({ name, state, queue, paused, pause, online, send, sendAudio, busy, toast, onSettings, onShot }: Props & Extra) {
  const [wide, expand] = useState(false)
  const [started, start] = useState(0)
  const [seconds, tick] = useState(0)
  const [level, meter] = useState(0)
  const [error, warn] = useState('')
  const [phase, setPhase] = useState('')
  const [requesting, wait] = useState(false)
  const [manual, edit] = useState('')
  const recorder = useRef<MediaRecorder | null>(null)
  const active = useRef(true)

  useEffect(() => () => {
    active.current = false
    if (recorder.current?.state === 'recording') recorder.current.stop()
  }, [])

  function fail(message: string) {
    warn(message)
    toast(message)
  }

  async function record() {
    if (started) { recorder.current?.stop(); start(0); return }
    if (!navigator.mediaDevices?.getUserMedia) { fail('当前环境不支持录音：getUserMedia 不可用，请改用「导入音频」'); return }
    let stream: MediaStream | undefined
    wait(true)
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!active.current) { stream.getTracks().forEach((t) => t.stop()); return }
      const mime = pickMime()
      let device: MediaRecorder
      try {
        device = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      } catch (err) {
        const e = err as Error
        stream.getTracks().forEach((t) => t.stop())
        fail('不支持该录音格式：' + e.name + ': ' + e.message + '，请改用「导入音频」')
        return
      }
      const context = new AudioContext()
      const analyser = context.createAnalyser()
      const buffer = new Uint8Array(analyser.fftSize)
      context.createMediaStreamSource(stream).connect(analyser)
      const chunks: Blob[] = []
      const time = Date.now()
      recorder.current = device
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(buffer)
        meter(Math.min(1, Math.max(...buffer.map((v) => Math.abs(v - 128))) / 64))
        tick(Math.floor((Date.now() - time) / 1000))
      }, 120)
      device.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
      device.onerror = () => fail('录音设备出错，请重试或改用「导入音频」')
      device.onstop = () => {
        clearInterval(timer)
        void context.close()
        meter(0); start(0)
        stream?.getTracks().forEach((t) => t.stop())
        const type = device.mimeType || mime || 'audio/webm'
        const blob = new Blob(chunks, { type })
        if (blob.size === 0) { fail('录音数据为空（blob.size=0）：可能麦克风未授权或格式不受支持，请改用「导入音频」'); return }
        setPhase('上传中…')
        void sendAudio(blob)
          .then(() => setPhase('已保存 · 待转写对齐'))
          .catch((err: Error) => { setPhase(''); fail('录音上传失败：' + err.name + ': ' + err.message) })
      }
      device.start(1000) // timeslice 分片，避免长录音丢帧
      start(time); tick(0); warn(''); setPhase('录音中…')
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop())
      const e = err as Error
      if (e.name === 'NotAllowedError') fail('麦克风权限被拒绝：请在系统设置中允许本 App 使用麦克风')
      else if (e.name === 'NotFoundError') fail('未找到麦克风设备')
      else fail('录音失败：' + e.name + ': ' + e.message)
    } finally {
      wait(false)
    }
  }

  function importAudio(file?: File) {
    if (!file) return
    if (!file.type.startsWith('audio')) { fail('请选择音频文件（' + (file.type || '未知类型') + '）'); return }
    setPhase('上传中…')
    void sendAudio(file)
      .then(() => setPhase('已保存 · 待转写对齐'))
      .catch((err: Error) => { setPhase(''); fail('音频上传失败：' + err.name + ': ' + err.message) })
  }

  const latest = state.events.filter((item) => item.result).at(-1)

  return (
    <main className={'stage ' + (wide ? 'wide' : '')}>
      <button className="switch" onClick={() => expand(!wide)}><Maximize2 />{wide ? '预览框' : '全屏'}</button>
      <section className="phone">
        <header className="capTop">
          <b className="capName" title={name}>{name}</b>
          <button className="capSet" onClick={onSettings}><Settings /><span>设置</span></button>
        </header>
        <div className="capStatus">
          <span className={'pill ' + (started ? 'live' : '')}><i />{started ? '录制中' : '未录制'}</span>
          <div className="capStatusRight">
            <button className="capToggle" role="switch" aria-checked={paused} onClick={() => pause(!paused)}>{paused ? '模拟离线' : online ? '在线' : '离线'}<i /></button>
            <button className="capQueue" onClick={onSettings}><CloudUpload />队列 {queue.length}</button>
          </div>
        </div>
        <div className="capMeter">
          <output>{new Date(seconds * 1000).toISOString().slice(11, 19)}</output>
          <div className="volume">{Array.from({ length: 28 }, (_, i) => (
            <i key={i} style={{ height: 4 + level * 34 * (1 - Math.abs(i - 14) / 16), background: level > i / 28 ? '#0F6B60' : undefined }} />
          ))}</div>
          <small className={error ? 'caperr' : ''}>{error || phase || (started ? '结束后自动上传并转写' : '轻点开始记录，或导入音频')}</small>
        </div>
        <aside className="capLatest">
          <small>最近讲解</small>
          <p>{latest?.text || '等待课堂记录'}</p>
          {concept(latest) && <span className="token">{concept(latest)}</span>}
        </aside>
        {busy && <Waiting title="正在同步课堂记录" />}
        <div className="capDock">
          <button onClick={() => void send('question', '没听懂 · 待回顾').catch((e: Error) => fail('标记失败：' + e.message))}><Bookmark /><span>没听懂</span></button>
          <button className={started ? 'stop' : 'primary'} onClick={record} disabled={requesting}>{started ? <Square /> : <Mic />}<span>{started ? '结束' : requesting ? '授权中' : '开始录制'}</span></button>
          {onShot
            ? <button onClick={onShot}><Camera /><span>拍板书</span></button>
            : <label><Camera /><span>拍板书</span><input hidden type="file" accept="image/png,image/jpeg,image/webp" capture="environment" onChange={(event) => { const f = event.target.files?.[0]; if (f) void send('photo', '板书照片', f).catch((e: Error) => fail('拍照上传失败：' + e.message)); event.target.value = '' }} /></label>}
        </div>
        <div className="capExtra">
          <label className="capImport"><FileAudio /><span>导入音频</span><input hidden type="file" accept="audio/*" onChange={(event) => { importAudio(event.target.files?.[0]); event.target.value = '' }} /></label>
          <div className="capManual">
            <Keyboard />
            <input value={manual} placeholder="手动输入课堂原话…" onChange={(e) => edit(e.target.value)} />
            <button disabled={!manual.trim()} onClick={() => { void send('text', manual.trim()).then(() => { edit(''); toast('已提交手动输入') }).catch((e: Error) => fail('提交失败：' + e.message)) }}>提交</button>
          </div>
        </div>
      </section>
    </main>
  )
}
