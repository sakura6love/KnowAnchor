import { createRoot } from 'react-dom/client'
import { useState, useEffect, useRef } from 'react'
import { Anchor, Columns3, Smartphone, Library, Brain, ScrollText, GitBranch, CircleHelp, WifiOff, Wifi } from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import { Workbench } from './pages/Workbench'
import { MobileCapture } from './pages/MobileCapture'
import { Mobile } from './pages/Mobile'
import { CourseDashboard, Memory, Report } from './pages/CourseDashboard'
import { ConceptGraph } from './pages/ConceptGraph'
import { Confusions } from './pages/Confusions'
import { api, type Course, type State, type Entry, type ConnState } from './lib/api'
import { save, flush, list } from './lib/offlineQueue'
import { isNative, getServerBase } from './lib/platform'
import './style.css'
import './mobile.css'

const MODE_TEXT: Record<string, string> = {
  REMOTE_READY: '远程待调用', REMOTE_AI: '远程在线', REMOTE_ERROR: '调用异常·已降级', LOCAL_FALLBACK: '本地模式',
}
const TABS = [
  { icon: Columns3, label: '工作台' }, { icon: Smartphone, label: '采集' }, { icon: Library, label: '课程' },
  { icon: Brain, label: '记忆' }, { icon: ScrollText, label: '报告' }, { icon: GitBranch, label: '概念脉络' },
  { icon: CircleHelp, label: '疑问诊所' },
]
type Probe = { ok: boolean; mode?: string; error?: string }

function App() {
  const [courses, setCourses] = useState<Course[]>([])
  const [cid, set] = useState(1)
  const [page, setPage] = useState(1)
  const [state, update] = useState<State>({ events: [], chapters: [], aliases: [], tree: [] })
  const [demo, script] = useState<string[]>([])
  const [status, statusSet] = useState<{ mode: string; last_error: string }>({ mode: '', last_error: '' })
  const [detail, showDetail] = useState(false)
  const [tab, go] = useState(0)
  const [paused, pause] = useState(false)
  const [busy, setBusy] = useState('')
  const [conn, setConn] = useState<ConnState>('checking')
  const [queue, drafts] = useState<Entry[]>([])
  const [toastMsg, setToast] = useState('')
  const [asr, setAsr] = useState<boolean | undefined>(undefined)
  const [speech, setSpeech] = useState(false)
  const lock = useRef(false), active = useRef(cid), toastTimer = useRef<number | undefined>(undefined)
  const mounted = useRef(true)
  active.current = cid
  const native = Capacitor.isNativePlatform()
  const showMobile = native || location.pathname.replace(/\/+$/, '').endsWith('/mobile')

  function toast(message: string) {
    setToast(message)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 3200)
  }
  function toEntries(rows: { id: string; time: number; kind: string; text: string; session: string }[]): Entry[] {
    return rows.map((row) => ({ id: row.id, time: row.time, kind: row.kind, text: row.text, session: row.session, media: '', revision: 1 }))
  }
  async function refresh() {
    const id = active.current
    const data = await api(id + '/state')
    if (id === active.current && mounted.current) update(data)
  }
  /** 只有后端 /api/health 真正可读才算在线；浏览器/系统的 online 标志只用来触发重试。 */
  async function probe(): Promise<Probe> {
    if (isNative() && !getServerBase()) {
      statusSet({ mode: '', last_error: '' })
      setConn('unconfigured')
      return { ok: false, error: '请先填写服务器地址' }
    }
    try {
      const h = await api('health')
      if (!mounted.current) return { ok: true, mode: h.mode }
      setConn('online')
      statusSet({ mode: h.mode || '', last_error: h.last_error || '' })
      setAsr(!!h.asr)
      return { ok: true, mode: h.mode }
    } catch (error) {
      const message = (error as Error)?.message || String(error)
      if (mounted.current) {
        setConn('offline')
        statusSet((prev) => ({ mode: prev.mode, last_error: message }))
      }
      return { ok: false, error: message }
    }
  }
  async function sync(reportError = false) {
    let rows: Awaited<ReturnType<typeof list>> = []
    try {
      rows = await list()
      drafts(toEntries(rows as never[]))
    } catch { /* 旧草稿箱不可用时仍继续在线同步 */ }
    if (lock.current || paused) return
    if (isNative() && !getServerBase()) { await probe(); return }
    lock.current = true
    try {
      const h = await probe()
      if (!h.ok) { if (reportError && h.error !== '请先填写服务器地址') toast('无法连接服务器：' + h.error); return }
      rows = await list()
      if (rows.length) { setBusy(rows[0].id); await flush() }
      const data = await api('courses')
      if (!mounted.current) return
      setCourses(data.courses); script(data.demo)
      await refresh()
    } catch (error) {
      const message = (error as Error)?.message || String(error)
      if (mounted.current) {
        setConn('offline')
        statusSet((prev) => ({ ...prev, last_error: message }))
      }
      if (reportError) toast('同步失败：' + message)
    } finally {
      lock.current = false
      if (mounted.current) {
        try { drafts(toEntries((await list()) as never[])) } catch { /* ignore */ }
        setBusy('')
      }
    }
  }
  async function recheck(): Promise<Probe> {
    const r = await probe()
    if (r.ok) void sync()
    return r
  }
  useEffect(() => {
    mounted.current = true
    void sync()
    const timer = window.setInterval(() => { void sync() }, 4000)
    const wake = () => { void sync() }
    const visible = () => { if (document.visibilityState === 'visible') void sync() }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', visible)
    return () => {
      mounted.current = false
      window.clearInterval(timer)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', visible)
    }
    // sync 通过 ref 访问最新状态；换课程/暂停状态变化时重新调度。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cid, paused])
  async function send(kind: string, text: string, file?: Blob, time?: number, contextEventId?: string) {
    try { await save(cid, kind, text, file, time, contextEventId ? { contextEventId } : undefined); await sync(true) } catch (error) { toast(String(error)); throw error }
  }
  async function sendAudio(file: Blob) { // 兼容旧调用：整段音频仍走原离线队列
    setSpeech(true)
    try {
      const type = file.type || 'audio/webm'
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'webm'
      await save(cid, 'audio', '课堂录音', file, Date.now(), { name: 'clip-' + Date.now() + '.' + ext, mime: type })
      await sync(true)
    } finally { setSpeech(false) }
  }
  function open(id: number, targetPage = 1) {
    if (!Number.isFinite(targetPage) || targetPage < 1) targetPage = 1
    if (id !== active.current) update({ events: [], chapters: [], aliases: [], tree: [] })
    set(id); setPage(targetPage); go(0)
  }
  const name = courses.find((course) => course.id === cid)?.name || '示例课程'
  const props = { cid, name, state, refresh, send, queue, busy, paused, pause, online: conn === 'online', toast, asr, transcribing: speech, sendAudio, conn, page, recheck }

  if (showMobile) {
    return <><Mobile {...props} courses={courses} open={open} />{toastMsg && <div className="toast mobile-toast" role="status">{toastMsg}</div>}</>
  }
  const label = conn === 'checking' ? '正在连接' : conn === 'unconfigured' ? '尚未配置' : conn === 'offline' ? '服务器离线' : (MODE_TEXT[status.mode] || '在线')
  const tip = conn === 'offline' ? (status.last_error || '无法连接后端服务') : status.mode === 'REMOTE_ERROR' ? (status.last_error || '远程调用异常，已降级本地') : label
  const pages = [
    <Workbench {...props} demo={demo} key={'w' + cid + '-' + page} />, <MobileCapture {...props} key={'m' + cid} />,
    <CourseDashboard {...props} courses={courses} open={open} />, <Memory {...props} />, <Report {...props} />,
    <ConceptGraph {...props} open={open} />, <Confusions {...props} open={open} />,
  ]
  return <>
    <div className="app">
      <aside className="rail">
        <div className="brand" title="知锚 KnowAnchor"><Anchor /></div>
        <nav className="railnav">{TABS.map((item, index) => {
          const Icon = item.icon
          return <button key={item.label} title={item.label} aria-label={item.label} aria-current={tab === index ? 'page' : undefined} className={tab === index ? 'on' : ''} onClick={() => go(index)}><Icon /><span>{item.label}</span></button>
        })}</nav>
        <div className="railfoot"><button title={paused ? '恢复同步' : '暂停同步'} aria-label="暂停或恢复同步" onClick={() => pause(!paused)}>{paused ? <Wifi /> : <WifiOff />}</button></div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="crumb"><span className="dot" />{name} · {TABS[tab].label}</div>
          <span className="spacer" />
          <small className="syncstate">{busy ? '同步中' : queue.length ? queue.length + ' 待传' : paused ? '已暂停同步' : ''}</small>
          <select className="coursesel" aria-label="当前课程" value={cid} disabled={paused} onChange={(event) => open(+event.target.value)}>{courses.map((course) => <option key={course.id} value={course.id}>{course.name}</option>)}</select>
          <button className={'statuspill ' + conn} title={tip} aria-label={'连接状态：' + label} aria-expanded={detail} onClick={() => showDetail(!detail)}><i />{label}</button>
        </header>
        {detail && <div className="statusdetail" role="status">连接：{label}　运行模式：{status.mode || '—'}{status.last_error ? '　最近错误：' + status.last_error : ''}<button className="linkbtn" onClick={() => void recheck()}>重新检测</button></div>}
        <div className="content">{pages[tab]}</div>
      </div>
    </div>
    {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
  </>
}
createRoot(document.getElementById('root')!).render(<App />)
