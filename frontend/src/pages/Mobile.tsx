import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera as CameraIcon, Mic, Square, Bookmark, FileAudio, Keyboard,
  Plus, FileText, AlertTriangle, RefreshCw, Trash2, Activity,
  ChevronRight, ChevronDown, ChevronUp, UploadCloud, Wifi, WifiOff,
  Languages, BookOpen, Loader,
} from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import { App as CapApp } from '@capacitor/app'
import {
  api, type Props, type Course, type Entry, type DocumentRow, type Job, type SessionRow,
  type GraphPayload, uploadDocument, getJob, getDocuments, getSessions,
  createSession, endSession, getGraph, compareSentence, type CompareResult,
  labels, clock, type LiveTerm,
} from '../lib/api'
import { getServerBase, setServerBase, apiUrl, serverProblem } from '../lib/platform'
import { list as listDrafts, flush as flushOld, discard as discardOld, type Draft } from '../lib/offlineQueue'
import {
  newLiveSession, enqueueChunk, enqueueText, pendingCount, failedCount,
  flushLive, listFailedLive, retryFailedLive, discardLive, type LiveDraft,
} from '../lib/liveQueue'
import { startLiveCapture, type LiveCaptureHandle } from '../lib/liveAudio'
import { Empty } from '../components/UI'

const VERSION_NOTE = '当前版本：原生连续采集（AudioRecord 16kHz / 本地能量 VAD 自动切句）+ 实时分块转写 + 单次合并翻译与对齐；离线分块先落本机 IndexedDB，恢复网络自动补传'
type Tab = 'class' | 'docs' | 'read' | 'settings'
const TABS: [Tab, string][] = [['class', '课堂'], ['docs', '资料'], ['read', '精读'], ['settings', '设置']]
type Shot = { url: string; status: string }

function fmtDuration(total: number): string {
  const s = Math.max(0, Math.floor(total))
  return new Date(s * 1000).toISOString().slice(11, 19)
}

function trimQuote(text: string, max = 70): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}

const emptyBars = () => Array.from({ length: 36 }, () => 0)

export function Mobile(props: Props & { courses: Course[]; open: (id: number, page?: number) => void }) {
  const native = Capacitor.isNativePlatform()
  const noServer = native && !getServerBase()
  const [tab, setTab] = useState<Tab>('class')
  const [shots, setShots] = useState<Shot[]>([])
  const [focus, setFocus] = useState('')

  async function shot() {
    try {
      const photo = await Camera.getPhoto({ resultType: CameraResultType.DataUrl, source: CameraSource.Camera, quality: 70 })
      if (!photo.dataUrl) throw new Error('未获取到照片数据')
      const blob = await (await fetch(photo.dataUrl)).blob()
      const url = photo.dataUrl
      setShots((list) => [...list, { url, status: '上传中' }])
      props.send('photo', '板书照片', blob)
        .then(() => setShots((list) => list.map((s) => (s.url === url ? { ...s, status: '已同步' } : s))))
        .catch((error: Error) => {
          setShots((list) => list.map((s) => (s.url === url ? { ...s, status: '失败' } : s)))
          props.toast('板书上传失败：' + error.message)
        })
    } catch (error) {
      const e = error as Error
      if (/cancel/i.test(e.message)) return
      props.toast('拍照失败：' + e.name + ': ' + e.message)
    }
  }

  return (
    <div className={'mapp ' + (native ? 'native' : 'preview')}>
      {noServer && <button className="mbanner" onClick={() => setTab('settings')}>未配置服务器地址，点击前往设置 →</button>}
      <div className="mcontent">
        {tab === 'class' && <ClassTab {...props} shots={shots} onShot={native ? shot : undefined} onSettings={() => setTab('settings')} onOpenRead={(id) => { setFocus(id); setTab('read') }} />}
        {tab === 'docs' && <DocsTab {...props} onRead={(id) => { setFocus(id); setTab('read') }} />}
        {tab === 'read' && <ReadTab {...props} focus={focus} />}
        {tab === 'settings' && <SettingsTab {...props} />}
      </div>
      <nav className="mnav">{TABS.map(([key, label]) => (
        <button key={key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{label}</button>
      ))}</nav>
    </div>
  )
}

function Highlighted({ text, terms }: { text: string; terms?: LiveTerm[] }) {
  const words = useMemo(() => {
    const set = new Set<string>()
    for (const term of terms || []) {
      const w = (term.en || '').trim()
      if (w) set.add(w)
    }
    return Array.from(set).sort((a, b) => b.length - a.length)
  }, [terms])
  if (!words.length || !text) return <p className="mtrans">{text || '暂无英译'}</p>
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  let re: RegExp
  try {
    re = new RegExp('(' + escaped.join('|') + ')', 'gi')
  } catch {
    return <p className="mtrans">{text}</p>
  }
  const lower = new Set(words.map((w) => w.toLowerCase()))
  const parts = text.split(re)
  return <p className="mtrans">{parts.map((part, i) => (
    lower.has(part.toLowerCase()) ? <mark className="mterm" key={i}>{part}</mark> : <span key={i}>{part}</span>
  ))}</p>
}

function LiveCard({ row, onOpen }: { row: Entry; onOpen: (id: string) => void }) {
  const [showLiteral, setShowLiteral] = useState(false)
  const result = row.result
  const live = result?.live
  const hit = result?.candidates?.[0]
  const status = result?.status || 'unmatched'
  const statusLabel = status === 'confirmed' ? '已锚定' : status === 'pending' ? '待确认' : '未对应'
  const backfilled = Boolean(live?.backfilled)
  const academic = live?.academic_translation || ''
  const literal = live?.literal_translation || ''
  const liveError = live?.error

  return <article className={'mlivecard ' + status}>
    <header className="mlchead">
      <span className="mlctime">{clock(row.time)}</span>
      <span className={'mlcstatus ' + status}><i className={'mdot ' + status} />{statusLabel}</span>
      {backfilled && <span className="mlcbackfill">后文回填</span>}
      {hit && <span className="mlcpage">p.{hit.page}</span>}
    </header>
    <p className="mlczh">{row.text || '（未识别到语音）'}</p>
    {academic
      ? <><div className="mlctranslabel"><Languages />学术英译</div><Highlighted text={academic} terms={live?.key_terms} /></>
      : <div className="mlctranslabel muted">{liveError ? '英译暂不可用：' + liveError : live ? '暂无英译' : '该记录无实时译文（实时听记上线前）'}</div>}
    <div className="mlcanchor">
      <div className="mlcanchortop">
        <i className={'mdot ' + status} />
        <b>{status === 'confirmed' ? (hit?.concept || result?.relation || '教材锚点') : status === 'pending' ? '等待后文确认' : '暂未对应'}</b>
        {status === 'confirmed' && hit?.chapter && <em>{hit.chapter}</em>}
      </div>
      {status === 'confirmed' && hit
        ? <p className="mlcquote">「{trimQuote(hit.quote, 70)}」</p>
        : status === 'pending' && hit
          ? <p className="mlchint">候选 p.{hit.page}「{trimQuote(hit.quote, 46)}」；{trimQuote(result?.reason || '匹配依据不足，等后文补充。', 86)}</p>
          : <p className="mlchint">{trimQuote(result?.reason || (live ? '当前教材没有足够线索，不强行对齐。' : '等待翻译与对齐…'), 100)}</p>}
      {result?.confusable_concepts?.length ? <p className="mlcconfuse">易混：{result.confusable_concepts.join('、')}</p> : null}
      {backfilled && result?.backfill_update?.reason ? <p className="mlcbackfilled">回填依据：「{trimQuote(result.backfill_update.reason, 90)}」</p> : null}
      <div className="mlcactions">
        <button onClick={() => onOpen(row.id)}><BookOpen />原文与证据<ChevronRight /></button>
        {literal && <button onClick={() => setShowLiteral((v) => !v)} aria-expanded={showLiteral}>
          <Languages />{showLiteral ? '收起直译' : '对照普通直译'}{showLiteral ? <ChevronUp /> : <ChevronDown />}
        </button>}
      </div>
      {literal && showLiteral && <div className="mlclit"><span>普通直译 · 仅作字面对照</span><p>{literal}</p></div>}
    </div>
  </article>
}

function ClassTab(props: Props & { shots: Shot[]; onShot?: () => void; onSettings: () => void; onOpenRead: (id: string) => void }) {
  const { state, online, paused, pause, send, sendAudio, name, shots, onShot, cid, refresh, toast } = props
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'stopping'>('idle')
  const [startedAt, setStartedAt] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const [bars, setBars] = useState<number[]>(emptyBars)
  const [error, setError] = useState('')
  const [manual, setManual] = useState('')
  const [showManual, setShowManual] = useState(false)
  const [liveItems, setLiveItems] = useState<Entry[]>([])
  const [pending, setPending] = useState(0)
  const [failed, setFailed] = useState(0)
  const [flushing, setFlushing] = useState(false)
  const handleRef = useRef<LiveCaptureHandle | null>(null)
  const sessionRef = useRef('')
  const cidRef = useRef(cid)
  const flushingRef = useRef(false)
  const mountedRef = useRef(true)
  const pumpRef = useRef<() => Promise<void>>(() => Promise.resolve())
  const feedRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  cidRef.current = cid

  async function refreshPending() {
    try {
      const [p, f] = await Promise.all([pendingCount(cidRef.current), failedCount(cidRef.current)])
      if (mountedRef.current) { setPending(p); setFailed(f) }
    } catch { /* IndexedDB 不可用时不影响录音 */ }
  }

  async function pump() {
    if (!mountedRef.current || flushingRef.current || paused) return
    if (!online) return
    flushingRef.current = true
    setFlushing(true)
    try {
      const summary = await flushLive(cidRef.current, (event) => {
        if (!mountedRef.current) return
        setLiveItems((prev) => {
          const map = new Map(prev.map((e) => [e.id, e]))
          map.set(event.id, event)
          return Array.from(map.values())
        })
        void refresh().catch(() => { /* 状态刷新失败时仍保留实时卡片 */ })
        void refreshPending()
      })
      if (summary.items.length && mountedRef.current) await refresh().catch(() => {})
      await refreshPending()
    } catch { /* 网络错误保留草稿，由下一次轮询重试 */ }
    finally {
      flushingRef.current = false
      if (mountedRef.current) setFlushing(false)
    }
  }
  pumpRef.current = pump

  useEffect(() => {
    mountedRef.current = true
    void refreshPending().then(() => { if (online && !paused) void pumpRef.current() })
    return () => {
      mountedRef.current = false
      const handle = handleRef.current
      handleRef.current = null
      handle?.dispose()
    }
    // 仅挂载/卸载执行；online/paused 变化由下方 effect 处理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (online && !paused) void pumpRef.current()
  }, [online, paused, cid])

  useEffect(() => {
    const id = window.setInterval(() => { if (online && !paused) void pumpRef.current() }, 3000)
    return () => window.clearInterval(id)
  }, [online, paused])

  useEffect(() => {
    if (phase !== 'recording') return
    const id = window.setInterval(() => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000))), 200)
    return () => window.clearInterval(id)
  }, [phase, startedAt])

  const liveFeed = useMemo(() => {
    const map = new Map<string, Entry>()
    for (const entry of state.events) {
      if ((entry.kind === 'audio' || entry.kind === 'text') && entry.result) map.set(entry.id, entry)
    }
    for (const entry of liveItems) {
      const prev = map.get(entry.id)
      if (!prev || (entry.revision || 0) > (prev.revision || 0)) map.set(entry.id, entry)
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time).slice(-40)
  }, [state.events, liveItems])

  useEffect(() => {
    if (phase === 'recording' || phase === 'stopping') followRef.current = true
    const el = feedRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [liveFeed, phase])

  async function start() {
    if (phase !== 'idle') return
    setError('')
    setPhase('starting')
    const session = newLiveSession()
    sessionRef.current = session
    try {
      const handle = await startLiveCapture({
        onLevel: (level) => {
          if (!mountedRef.current) return
          const value = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0))
          setBars((prev) => [...prev.slice(1), value])
        },
        onChunk: (chunk) => {
          void enqueueChunk(cidRef.current, sessionRef.current, chunk)
            .then(async () => {
              if (!mountedRef.current) return
              await refreshPending()
              void pumpRef.current()
            })
            .catch((err: Error) => { if (mountedRef.current) setError('分块落盘失败：' + err.message) })
        },
        onState: (recording, reason) => {
          if (recording) return
          if (mountedRef.current) {
            handleRef.current = null
            setPhase('idle')
            setStartedAt(0)
            setSeconds(0)
            setBars(emptyBars())
            if (reason === 'app_paused') toast('App 退到后台，已自动收句；已录制内容会保留并补传')
            else if (reason === 'capture_error') setError('麦克风采集中断，请检查是否被其他应用占用')
          }
          void pumpRef.current()
        },
        onError: (message) => {
          if (mountedRef.current) { setError(message); toast(message) }
        },
      })
      if (!mountedRef.current) { handle.dispose(); return }
      handleRef.current = handle
      setStartedAt(Date.now())
      setSeconds(0)
      setPhase('recording')
      followRef.current = true
      setError('')
      void refreshPending()
    } catch (err) {
      if (!mountedRef.current) return
      setPhase('idle')
      handleRef.current = null
      const e = err as Error
      if (e.name === 'MicPermissionError' || /权限|permission/i.test(e.message || '')) {
        setError('麦克风权限被拒：请允许授权；若已永久拒绝，到 系统设置 → 应用 → 知锚 → 权限 中开启录音后重试')
      } else if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
        setError('麦克风权限被拒：请在浏览器地址栏允许使用麦克风后重试')
      } else {
        setError('无法开始录音：' + (e.message || e.name || '未知错误'))
      }
    }
  }

  async function stop() {
    if (phase !== 'recording') return
    setPhase('stopping')
    const handle = handleRef.current
    if (!handle) { setPhase('idle'); return }
    try {
      await handle.stop()
    } catch (err) {
      setError('停止录音时出错：' + (err as Error).message)
    } finally {
      handle.dispose()
      if (handleRef.current === handle) handleRef.current = null
      if (mountedRef.current) {
        setPhase('idle')
        setStartedAt(0)
        setSeconds(0)
        setBars(emptyBars())
      }
      void refreshPending().then(() => pumpRef.current())
    }
  }

  function toggleRecord() {
    if (phase === 'idle') void start()
    else if (phase === 'recording') void stop()
  }

  async function submitManual() {
    const text = manual.trim()
    if (!text) return
    if (!sessionRef.current) sessionRef.current = newLiveSession()
    try {
      await enqueueText(cidRef.current, sessionRef.current, text, Date.now())
      setManual('')
      setShowManual(false)
      await refreshPending()
      void pumpRef.current()
    } catch (err) {
      setError('保存失败：' + (err as Error).message)
    }
  }

  const recording = phase === 'recording'
  return <div className="mtab mclass">
    <header className="mtabhead"><b>{name}</b>
      <span className="end" />
      <button className={'chip ' + (online ? 'active' : '')} onClick={() => pause(!paused)} title={paused ? '暂停同步，点击恢复' : '点击暂停同步'}>
        {online ? <Wifi /> : <WifiOff />}{online ? (paused ? '已暂停同步' : '在线') : '离线'}
      </button>
    </header>
    <section className="mrecstage">
      <div className="mrectop">
        <output className="mtimer">{fmtDuration(seconds)}</output>
        <div className="mrecstate">
          <span className={'mstate' + (recording ? ' live' : '')}>
            {recording && <i className="mpulse" />}
            {recording ? '录音中' : phase === 'starting' ? '正在开启麦克风…' : phase === 'stopping' ? '正在收句…' : (online ? '就绪' : '离线就绪')}
          </span>
          <small>{recording ? (flushing ? '识别与对齐中 · 边听边生成' : '停顿约 0.45 秒自动切句') : '轻点麦克风，开始实时听记'}</small>
        </div>
      </div>
      <div className="mwave" aria-hidden="true">{bars.map((b, i) => (
        <i key={i} style={{ height: Math.max(4, Math.round(4 + b * 42)) + 'px' }} className={recording ? 'on' : ''} />
      ))}</div>
    </section>
    {error && <div className="mrecnote error" role="alert">{error}</div>}
    <div className="mrecbar">
      <button className="mact" onClick={() => void send('question', '没听懂 · 待回顾').catch((e: Error) => setError(e.message))}><Bookmark /><span>没听懂</span></button>
      <button className={'mrecbtn' + (recording ? ' stop' : '')} disabled={phase === 'starting' || phase === 'stopping'} onClick={toggleRecord} aria-label={recording ? '停止录音' : '开始录音'}>
        {phase === 'starting' || phase === 'stopping' ? <Loader className="mspin" /> : recording ? <Square /> : <Mic />}
      </button>
      {onShot
        ? <button className="mact" onClick={onShot}><CameraIcon /><span>拍板书</span></button>
        : <span className="mact ghost" aria-hidden="true" />}
    </div>
    <div className="mchips">
      <label className="mchip"><FileAudio />导入音频<input hidden type="file" accept="audio/*" onChange={(e) => {
        const f = e.target.files?.[0]
        if (f) void sendAudio(f).catch((err: Error) => setError('音频上传失败：' + err.message))
        e.target.value = ''
      }} /></label>
      <button className="mchip" onClick={() => setShowManual((v) => !v)}><Keyboard />手动输入</button>
      {(pending > 0 || failed > 0 || flushing) && <span className={'mqueuebadge' + (!online || paused ? ' off' : '')}>
        {flushing ? '正在处理…' : (failed > 0 ? '待传 ' + pending + ' · 失败 ' + failed : '待传 ' + pending)}
      </span>}
    </div>
    {showManual && <div className="manualrow"><Keyboard /><input value={manual} placeholder="手动输入课堂原话…" onChange={(e) => setManual(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submitManual() }} /><button disabled={!manual.trim()} onClick={() => { void submitManual() }}>提交</button></div>}
    {shots.length > 0 && <div className="mgallery">{shots.map((s, i) => <figure key={i}><img src={s.url} alt="板书" /><figcaption className={s.status === '失败' ? 'bad' : ''}>{s.status}</figcaption></figure>)}</div>}
    <div className="mlivehead">
      <span>课堂流</span>
      <small>{online && !paused ? '中文原话 · 学术英译 · 教材锚点' : '离线继续保存，恢复网络后自动补传'}</small>
    </div>
    <div className="mlivefeed" ref={feedRef} onScroll={(e) => {
      const el = e.currentTarget
      followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
    }}>
      {liveFeed.map((row) => <LiveCard key={row.id} row={row} onOpen={props.onOpenRead} />)}
      {!liveFeed.length && <Empty title="还没有课堂记录">点击圆形麦克风开始录音，知锚会边听边切句、翻译并锚定教材原文。</Empty>}
    </div>
  </div>
}

function DocsTab(props: Props & { onRead: (id: string) => void }) {
  const { cid, toast } = props
  const [docs, setDocs] = useState<DocumentRow[]>([])
  const [role, setRole] = useState('textbook')
  const [job, setJob] = useState<Job | null>(null)
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [graph, setGraph] = useState<GraphPayload | null>(null)
  const [expanded, setExpanded] = useState('')
  const [newName, setNewName] = useState('')
  async function reload() {
    try { setDocs((await getDocuments(cid)).documents); setSessions((await getSessions(cid)).sessions); setGraph(await getGraph(cid)) } catch { /* offline */ }
  }
  useEffect(() => { void reload() }, [cid])
  async function upload(file?: File) {
    if (!file) return
    try {
      const r = await uploadDocument(cid, file, role) as { job_id?: number; status?: string }
      if (r.status === 'exists') { toast('相同文件已存在，已跳过'); await reload(); return }
      let cur: Job | null = null
      for (let i = 0; i < 150; i += 1) { cur = await getJob(r.job_id as number); setJob(cur); if (cur.status === 'success' || cur.status === 'failed') break; await new Promise((z) => setTimeout(z, 600)) }
      if (cur?.status === 'success') { toast('资料解析完成'); await reload() } else toast('解析失败：' + (cur?.error || '未知'))
    } catch (e) { toast(String(e)) }
  }
  async function createCourse(file?: File) {
    if (!file || !newName.trim()) { toast('请填写课程名并选择 PDF'); return }
    const data = new FormData(); data.set('name', newName.trim()); data.set('file', file)
    try { const id = await api('courses', data); toast('课程已创建 #' + id); setNewName(''); await props.refresh() } catch (e) { toast(String(e)) }
  }
  const pageToEvent = (page: string) => props.state.events.find((e) => e.result?.candidates.some((c) => String(c.page) === page))
  return <div className="mtab">
    <h2 className="mtitle">资料与课次</h2>
    <section className="mcard">
      <h3>新建课程（PDF）</h3>
      <div className="manualrow"><input value={newName} placeholder="课程名称" onChange={(e) => setNewName(e.target.value)} />
        <label className="chip"><UploadCloud />选择<input hidden type="file" accept=".pdf" onChange={(e) => { void createCourse(e.target.files?.[0]); e.target.value = '' }} /></label></div>
    </section>
    <section className="mcard">
      <h3>为本课程添加资料</h3>
      <div className="roleseg">{Object.entries({ textbook: '教材', slides: '课件', handout: '讲义', glossary: '词表' }).map(([k, l]) => <button key={k} className={role === k ? 'active' : ''} onClick={() => setRole(k)}>{l}</button>)}</div>
      <label className="drop small"><UploadCloud /><b>拖入或选择 PDF/PPTX/DOCX/MD/TXT/CSV</b><small>旧 .ppt/.doc 请另存为 .pptx/.docx</small><input hidden type="file" accept=".pdf,.pptx,.docx,.md,.txt,.csv" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} /></label>
      {job && <div className="jobbar"><span>{job.stage}</span><div className="track"><i style={{ width: job.progress_pct + '%' }} /></div><small>{job.progress_pct}%</small></div>}
      <div className="doclist">{docs.map((d) => <div className="docrow" key={d.id}><FileText /><b>{d.filename}</b><span className="tag">{d.file_type}</span><small>{d.page_count}页</small>{d.is_scanned ? <AlertTriangle className="warnicon" /> : null}</div>)}{!docs.length && <small className="muted">暂无资料</small>}</div>
    </section>
    <section className="mcard">
      <h3>课次管理</h3>
      <div className="line"><button className="chip" onClick={() => void createSession(cid, '课次 ' + new Date().toLocaleDateString('zh-CN')).then(reload).catch((e: Error) => toast(e.message))}><Plus />新建课次</button>
        {sessions.filter((s) => s.status === 'active').map((s) => <button key={s.id} className="chip" onClick={() => void endSession(s.id).then(reload).catch((e: Error) => toast(e.message))}>{s.title}结束</button>)}</div>
      <div className="sessionbar">{sessions.map((s) => <span key={s.id} className="chip">{s.title} · {s.status}</span>)}</div>
    </section>
    <section className="mcard">
      <h3>概念脉络</h3>
      {!graph?.nodes.length ? <small className="muted">尚无图谱（需先解析资料）</small> : graph.nodes.slice(0, 40).map((n) => {
        const open = expanded === String(n.id)
        const target = n.page_or_slide ? pageToEvent(n.page_or_slide) : undefined
        return <div key={n.id} className="mnode">
          <button onClick={() => setExpanded(open ? '' : String(n.id))}><b>{n.canonical_name}</b><small>提及{n.mention_count} · 确认{n.confirmed_count}</small></button>
          {open && <div className="mnodedetail">
            {graph.edges.filter((e) => e.source_node_id === n.id || e.target_node_id === n.id).map((e) => {
              const other = graph.nodes.find((x) => x.id === (e.source_node_id === n.id ? e.target_node_id : e.source_node_id))
              return <div key={e.id} className="grayline"><span>{e.edge_type}</span>{other?.canonical_name}</div>
            })}
            {target ? <button className="chip" onClick={() => props.onRead(target.id)}>查看原文 p.{n.page_or_slide}</button> : <small className="muted">暂无对应课堂记录</small>}
          </div>}
        </div>
      })}
    </section>
  </div>
}

function ReadTab(props: Props & { focus: string }) {
  const { state, cid, toast } = props
  const [sub, setSub] = useState<'timeline' | 'text' | 'evidence'>('timeline')
  const [selected, setSelected] = useState(props.focus || state.events.at(-1)?.id || '')
  useEffect(() => { if (props.focus) { setSelected(props.focus); setSub('text') } }, [props.focus])
  const row = state.events.find((e) => e.id === selected) || state.events.at(-1)
  const result = row?.result
  const hit = result?.candidates?.[0]
  const live = result?.live
  const [compare, setCompare] = useState<CompareResult | null>(null)
  async function openCompare() {
    if (!row) return
    try { setCompare(await compareSentence(cid, { utterance_id: row.id, text: row.text })) } catch (e) { toast(String(e)) }
  }
  return <div className="mtab">
    <div className="subtabs">{[['timeline', '时间轴'], ['text', '教材原文'], ['evidence', '证据与对照']].map(([k, l]) => <button key={k} className={sub === k ? 'active' : ''} onClick={() => setSub(k as typeof sub)}>{l}</button>)}</div>
    {sub === 'timeline' && <div className="mfeed">{state.events.length ? [...state.events].reverse().map((e) => <button className={'mfeedrow ' + (e.id === selected ? 'active' : '')} key={e.id} onClick={() => { setSelected(e.id); setSub('text') }}><i className={'dot ' + (e.result?.status || 'unmatched')} /><div><b>{clock(e.time)}</b><span>{e.text}</span>{e.result && <small>{labels[e.result.status]}</small>}</div></button>) : <Empty title="暂无课堂记录" />}</div>}
    {sub === 'text' && (!row
      ? <Empty title="暂无教材原文">还没有课堂记录。</Empty>
      : <div className="mcard">
        <small>{row.text}</small>
        {live?.academic_translation && <div className="mlcblock"><div className="mlctranslabel"><Languages />学术英译</div><Highlighted text={live.academic_translation} terms={live.key_terms} /></div>}
        {live?.literal_translation && <details className="mlclit read"><summary>对照普通直译</summary><p>{live.literal_translation}</p></details>}
        {hit
          ? <><blockquote className="quote">{hit.quote}</blockquote><p>p.{hit.page} · {hit.chapter}</p><button className="chip" onClick={() => setSub('evidence')}>查看证据 <ChevronRight /></button></>
          : !live?.academic_translation
            ? <Empty title="暂无教材原文">该句暂无对齐候选。</Empty>
            : <p className="muted">{result?.reason || '该句暂无对齐候选。'}</p>}
      </div>)}
    {sub === 'evidence' && (!row ? <Empty title="暂无证据" /> : <div className="mcard">
      <div className="line"><span className={'pill ' + (result?.status || 'unmatched')}>{labels[(result?.status || 'unmatched') as keyof typeof labels]}</span>{result?.reranked && <span className="tag reranked">语义重排确认</span>}<span className="end" /></div>
      <p>{result?.reason || '—'}</p>
      {hit?.score_breakdown && Object.entries({ 语义: 'S_fused', 上下文: 'S_context', 章节: 'S_chapter', 关联: 'S_graph', 历史: 'S_history' }).map(([l, k]) => <div className="bar" key={k}><span>{l}</span><div className="track"><i style={{ width: ((hit.score_breakdown?.[k] ?? 0) * 100) + '%' }} /></div><small>{((hit.score_breakdown?.[k] ?? 0) * 100).toFixed(0)}%</small></div>)}
      {result?.confusable_concepts?.length ? <div className="confusable">易混辨析：{result.confusable_concepts.map((c) => <span className="pill" key={c}>{c}</span>)}</div> : null}
      <button className="chip" onClick={openCompare}>三路对照</button>
      {compare && <div className="compare-grid"><div className="cmpcol"><h4>字面直译</h4><p>{compare.naive_translate?.translation || '—'}</p></div><div className="cmpcol"><h4>静态 RAG</h4><blockquote className="quote">{compare.static_rag?.top1?.quote || '—'}</blockquote></div><div className="cmpcol full"><h4>知锚完整</h4><p>{compare.knowanchor_full?.reason || '—'}</p><small>{compare.cached ? '缓存命中' : '实时计算'} · {compare.knowanchor_full?.mode}</small></div></div>}
    </div>)}
  </div>
}

function SettingsTab(props: Props) {
  const native = Capacitor.isNativePlatform()
  const [server, setServer] = useState(getServerBase())
  const [testMsg, setTest] = useState('')
  const [queue, setQueue] = useState<Draft[]>([])
  const [livePending, setLivePending] = useState(0)
  const [liveFailed, setLiveFailed] = useState<LiveDraft[]>([])
  const [diag, setDiag] = useState<string[]>([])
  const [version, setVersion] = useState('—')
  useEffect(() => { void CapApp.getInfo().then((i) => setVersion(i.version + ' (' + i.build + ')')).catch(() => {}) }, [])
  async function refreshQueues() {
    try {
      setQueue(await listDrafts() as Draft[])
      setLivePending(await pendingCount())
      setLiveFailed(await listFailedLive())
    } catch { /* ignore */ }
  }
  useEffect(() => { void refreshQueues() }, [])
  function save() { const p = serverProblem(server); if (p) { setTest(p); return } setServerBase(server); setServer(server.trim()); setTest('已保存') }
  async function testConn() {
    const p = serverProblem(server); if (p) { setTest(p); return }
    setServerBase(server); const url = apiUrl('/api/health'); setTest('测试中… ' + url)
    try { const r = await fetch(url); const j = await r.json(); setTest('连接成功：' + j.mode + '（HTTP ' + r.status + '）') }
    catch (e) { setTest('无法连接：' + url + '（' + (e as Error).name + '）— 检查局域网 IP/防火墙/后端') }
  }
  async function runDiag() {
    const out: string[] = []
    out.push('服务器地址：' + (getServerBase() || '（未配置）'))
    try { const url = apiUrl('/api/health'); const r = await fetch(url); const j = await r.json(); out.push('✓ 后端连通 ' + url + ' → HTTP ' + r.status + ' · ' + j.mode) }
    catch (e) { out.push('✗ 后端不通 ' + apiUrl('/api/health') + '（' + (e as Error).name + '）') }
    if (native) out.push('采集通道：原生 AudioRecord（LiveAudio 插件）')
    else out.push('采集通道：浏览器 WebAudio/MediaRecorder 回退')
    const mimes = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].filter((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m))
    out.push((mimes.length ? '✓' : '✗') + ' 浏览器支持录音格式：' + (mimes.join(', ') || '无'))
    try { const rows = await listDrafts(); const live = await pendingCount(); out.push('✓ IndexedDB 可用 · 旧离线草稿 ' + rows.length + ' 条 · 实时分块待传 ' + live + ' 条') } catch { out.push('✗ IndexedDB 不可用') }
    try { const q = await navigator.permissions.query({ name: 'microphone' as PermissionName }); out.push('麦克风权限状态：' + q.state) } catch { out.push('麦克风权限状态：未知（以原生授权结果为准）') }
    setDiag(out)
  }
  async function retry() {
    try {
      await flushOld()
      await retryFailedLive()
      await flushLive()
      await refreshQueues()
      props.toast('已尝试补传')
    } catch (e) { props.toast(String(e)) }
  }
  const total = queue.length + livePending + liveFailed.length
  return <div className="mtab">
    <h2 className="mtitle">设置与诊断</h2>
    <section className="mcard"><h3>服务器地址</h3>
      <input value={server} placeholder="http://10.236.14.177:8765" onChange={(e) => setServer(e.target.value)} />
      <div className="line"><button className="chip" onClick={save}>保存</button><button className="chip" onClick={testConn}>测试连接</button></div>
      {testMsg && <p className="muted">{testMsg}</p>}
    </section>
    <section className="mcard"><h3>离线队列 · {total}</h3>
      <button className="chip" onClick={retry}><RefreshCw />立即补传</button>
      {queue.map((d) => <div className="mqueue" key={d.id}><b>{d.kind}</b><span>{d.text.slice(0, 16)}</span><small>{new Date(d.time).toLocaleTimeString('zh-CN')}</small><button onClick={() => void discardOld(d.id).then(refreshQueues)}><Trash2 /></button></div>)}
      {liveFailed.map((d) => <div className="mqueue" key={d.id}><b>{d.kind === 'chunk' ? '实时分块' : '手动文本'}</b><span>{d.error || '发送失败'}</span><small>失败</small><button onClick={() => void discardLive(d.id).then(refreshQueues)}><Trash2 /></button></div>)}
      {livePending > 0 && <p className="muted">实时分块待传 {livePending} 条；保持 App 在前台且联网，会自动按时间顺序补传。</p>}
      {!total && <small className="muted">暂无待传草稿</small>}
    </section>
    <section className="mcard"><h3>真机自检</h3>
      <button className="chip" onClick={runDiag}><Activity />开始诊断</button>
      {diag.map((line, i) => <p key={i} className={line.startsWith('✓') ? 'okline' : line.startsWith('✗') ? 'badline' : 'muted'}>{line}</p>)}
    </section>
    <section className="mcard"><h3>应用更新</h3><p className="muted">当前版本 {version}</p><p className="muted">{VERSION_NOTE}</p></section>
  </div>
}
