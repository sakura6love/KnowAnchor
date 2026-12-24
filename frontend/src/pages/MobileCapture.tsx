import { useEffect, useRef, useState } from 'react'
import { Mic, Camera, Bookmark, Square, Maximize2, CloudUpload, Settings } from 'lucide-react'
import { type Props, clock, concept } from '../lib/api'
import { Waiting } from '../components/UI'

type Extra = { asr?: boolean; onSettings?: () => void; onShot?: () => void }

export function MobileCapture({
  name,
  state,
  queue,
  paused,
  pause,
  online,
  send,
  busy,
  toast,
  onSettings,
  onShot,
}: Props & Extra) {
  const [wide, expand] = useState(false),
    [started, start] = useState(0),
    [seconds, tick] = useState(0)
  const [level, meter] = useState(0),
    [error, warn] = useState(''),
    [requesting, wait] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null),
    active = useRef(true)
  useEffect(
    () => () => {
      active.current = false
      if (recorder.current?.state === 'recording') recorder.current.stop()
    },
    [],
  )
  async function record() {
    if (started) {
      recorder.current?.stop()
      start(0)
      return
    }
    let stream: MediaStream | undefined
    wait(true)
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!active.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      const context = new AudioContext(),
        analyser = context.createAnalyser(),
        buffer = new Uint8Array(analyser.fftSize)
      context.createMediaStreamSource(stream).connect(analyser)
      const device = new MediaRecorder(stream),
        chunks: Blob[] = [],
        time = Date.now()
      recorder.current = device
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(buffer)
        meter(Math.min(1, Math.max(...buffer.map((value) => Math.abs(value - 128))) / 64))
        tick(Math.floor((Date.now() - time) / 1000))
      }, 120)
      device.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data)
      }
      device.onstop = () => {
        clearInterval(timer)
        void context.close()
        meter(0)
        start(0)
        stream?.getTracks().forEach((track) => track.stop())
        if (chunks.length)
          void send('audio', '课堂录音', new Blob(chunks, { type: device.mimeType }), time).catch(() =>
            warn('保存失败'),
          )
      }
      device.start()
      start(time)
      tick(0)
      warn('')
    } catch {
      stream?.getTracks().forEach((track) => track.stop())
      warn('请允许麦克风访问，并使用本机或 HTTPS')
    } finally {
      wait(false)
    }
  }
  const latest = state.events.filter((item) => item.result).at(-1)
  return (
    <main className={'stage ' + (wide ? 'wide' : '')}>
      <button className="switch" onClick={() => expand(!wide)}>
        <Maximize2 />
        {wide ? '预览框' : '全屏'}
      </button>
      <section className="phone">
        {/* ① 顶栏 */}
        <header className="capTop">
          <b className="capName" title={name}>{name}</b>
          <button className="capSet" onClick={onSettings}>
            <Settings />
            <span>设置</span>
          </button>
        </header>
        {/* ② 状态条 */}
        <div className="capStatus">
          <span className={'pill ' + (started ? 'live' : '')}>
            <i />
            {started ? '录制中' : '未录制'}
          </span>
          <div className="capStatusRight">
            <button className="capToggle" role="switch" aria-checked={paused} onClick={() => pause(!paused)}>
              {paused ? '模拟离线' : online ? '在线' : '离线'}
              <i />
            </button>
            <button className="capQueue" onClick={onSettings}>
              <CloudUpload />
              队列 {queue.length}
            </button>
          </div>
        </div>
        {/* ③ 中央计时与波形 */}
        <div className="capMeter">
          <output>{new Date(seconds * 1000).toISOString().slice(11, 19)}</output>
          <div className="volume">
            {Array.from({ length: 28 }, (_, index) => (
              <i
                key={index}
                style={{
                  height: 4 + level * 34 * (1 - Math.abs(index - 14) / 16),
                  background: level > index / 28 ? '#0F6B60' : undefined,
                }}
              />
            ))}
          </div>
          <small>{error || (started ? '结束后保存并转写' : '轻点下方开始记录，课后在工作台对齐教材')}</small>
        </div>
        {/* ④ 最近讲解 */}
        <aside className="capLatest">
          <small>最近讲解</small>
          <p>{latest?.text || '等待课堂记录'}</p>
          {concept(latest) && <span className="token">{concept(latest)}</span>}
        </aside>
        {busy && <Waiting title="正在同步课堂记录" />}
        {/* ⑤ 底部三键操作坞 */}
        <div className="capDock">
          <button onClick={() => void send('question', '没听懂 · 待回顾').catch(() => {})}>
            <Bookmark />
            <span>没听懂</span>
          </button>
          <button className={started ? 'stop' : 'primary'} onClick={record} disabled={requesting}>
            {started ? <Square /> : <Mic />}
            <span>{started ? '结束' : requesting ? '授权中' : '开始录制'}</span>
          </button>
          {onShot ? (
            <button onClick={onShot}>
              <Camera />
              <span>拍板书</span>
            </button>
          ) : (
            <label>
              <Camera />
              <span>拍板书</span>
              <input
                hidden
                type="file"
                accept="image/png,image/jpeg,image/webp"
                capture="environment"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void send('photo', '板书照片', file).catch(() => toast('请重新拍摄'))
                  event.target.value = ''
                }}
              />
            </label>
          )}
        </div>
      </section>
    </main>
  )
}
