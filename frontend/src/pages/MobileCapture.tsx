import { useEffect, useRef, useState } from 'react'
import {
  Mic,
  Camera,
  Bookmark,
  Square,
  Maximize2,
  CloudUpload,
  X,
} from 'lucide-react'
import { type Props, clock, concept } from '../lib/api'
import { Waiting } from '../components/UI'
export function MobileCapture({
  name,
  state,
  queue,
  paused,
  pause,
  online,
  send,
  busy,
  asr,
  toast,
}: Props & { asr?: boolean }) {
  const [wide, expand] = useState(false),
    [drawer, open] = useState(false),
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
        meter(
          Math.min(
            1,
            Math.max(...buffer.map((value) => Math.abs(value - 128))) / 64,
          ),
        )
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
          void send(
            'audio',
            '课堂录音',
            new Blob(chunks, { type: device.mimeType }),
            time,
          ).catch(() => warn('保存失败'))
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
        <div className="line">
          <b>{name}</b>
          <button className="end" onClick={() => open(true)}>
            <CloudUpload />
            队列 {queue.length}
          </button>
        </div>
        <div className="line">
          <span className={'pill ' + (started ? 'live' : '')}>
            <i />
            {started ? '录制中' : '未录制'}
          </span>
          <button
            className="end"
            role="switch"
            aria-checked={paused}
            onClick={() => pause(!paused)}
          >
            {paused ? '模拟离线' : online ? '在线' : '离线'}
            <i />
          </button>
        </div>
        <div className="meter">
          <output>
            {new Date(seconds * 1000).toISOString().slice(11, 19)}
          </output>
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
          <small>
            {error || (started ? '结束后保存并转写' : '经许可后开启麦克风')}
          </small>
        </div>
        <aside>
          <small>最近讲解</small>
          <p>{latest?.text || '等待课堂记录'}</p>
          {concept(latest) && <span className="token">{concept(latest)}</span>}
        </aside>
        {busy && <Waiting title="正在同步课堂记录" />}
        <div className="phoneButtons">
          <button
            onClick={() =>
              void send('question', '没听懂 · 待回顾').catch(() => {})
            }
          >
            <Bookmark />
            没听懂
          </button>
          <label>
            <Camera />
            拍板书
            <input
              hidden
              type="file"
              accept="image/png,image/jpeg,image/webp"
              capture="environment"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file)
                  void send('photo', '板书照片', file).catch(() =>
                    toast('请重新拍摄'),
                  )
                event.target.value = ''
              }}
            />
          </label>
          <button
            className={started ? 'stop' : 'primary'}
            onClick={record}
            disabled={requesting}
          >
            {started ? <Square /> : <Mic />}
            {started ? '结束课程' : requesting ? '授权中' : '开始录制'}
          </button>
        </div>
        <small>
          当前为 Web 端离线采集原型，原生端侧 ASR 为后续集成阶段。
          {asr === false ? '转写服务未配置。' : '联网后上传录音。'}
        </small>
        {drawer && (
          <div className="drawer">
            <div className="line">
              <b>待同步草稿 · {queue.length}</b>
              <button
                className="end"
                aria-label="关闭队列"
                onClick={() => open(false)}
              >
                <X />
              </button>
            </div>
            {!queue.length && <p>当前课程没有待补传的记录</p>}
            {queue.map((row) => (
              <p key={row.id}>
                {clock(row.time)}　{row.text} ·{' '}
                {busy === row.id ? '同步中' : '离线草稿'}
              </p>
            ))}
            {paused && (
              <button className="primary" onClick={() => pause(false)}>
                恢复同步
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  )
}
