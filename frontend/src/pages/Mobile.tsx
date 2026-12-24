import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Mic, Square, Bookmark, FileAudio, Keyboard, Plus, FileText, AlertTriangle, RefreshCw, Trash2,
  Activity, ChevronRight, ChevronDown, ChevronUp, UploadCloud, Wifi, WifiOff, Languages, BookOpen,
  Loader, Camera as CameraIcon, Library, UserRound, Check, Sparkles, FolderPlus, CalendarDays,
  Layers3, NotebookText, Search, ShieldCheck, CloudOff,
} from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import { App as CapApp } from '@capacitor/app'
import {
  api, type Props, type Course, type Entry, type DocumentRow, type Job, type SessionRow,
  type GraphPayload, uploadDocument, getJob, getDocuments, getSessions, createSession, endSession, deleteEvent,
  getGraph, compareSentence, type CompareResult, labels, clock, type LiveTerm,
  getConfusions, patchConfusion, type ConfusionRow,
} from '../lib/api'
import { getServerBase, setServerBase, apiUrl, serverProblem } from '../lib/platform'
import { list as listDrafts, flush as flushOld, discard as discardOld, type Draft } from '../lib/offlineQueue'
import {
  newLiveSession, enqueueChunk, enqueueText, pendingCount, failedCount,
  flushLive, listFailedLive, retryFailedLive, discardLive, type LiveDraft,
} from '../lib/liveQueue'
import { startLiveCapture, type LiveCaptureHandle } from '../lib/liveAudio'
import { Empty } from '../components/UI'

type Tab = 'class' | 'docs' | 'read' | 'settings'
const TABS: { key: Tab; label: string; icon: typeof Mic }[] = [
  { key: 'class', label: '上课', icon: Mic }, { key: 'docs', label: '资料', icon: Library },
  { key: 'read', label: '回看', icon: BookOpen }, { key: 'settings', label: '我的', icon: UserRound },
]
type Shot = { url: string; status: string }

function fmtDuration(total: number): string {
  const s = Math.max(0, Math.floor(total))
  return new Date(s * 1000).toISOString().slice(11, 19)
}
function trimQuote(text: string, max = 70): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}
const emptyBars = () => Array.from({ length: 32 }, () => 0)
const errText = (e: unknown) => (e as Error)?.message || String(e)
type ConfusionSnapshot = {
  text?: string; question?: string; status?: string; context_event_id?: string
  candidates?: { page?: number; chapter?: string; quote?: string }[]
}
function readSnapshot(conf?: ConfusionRow): ConfusionSnapshot {
  try { return JSON.parse(conf?.context_snapshot_json || '{}') } catch { return {} }
}

export function Mobile(props: Props & { courses: Course[]; open: (id: number, page?: number) => void }) {
  const native = Capacitor.isNativePlatform()
  const [tab, setTab] = useState<Tab>('class')
  const [focus, setFocus] = useState({ id: '', nonce: 0 })
  const noServer = native && !getServerBase() && props.conn !== 'online'
  const openRead = (id: string) => { setFocus((f) => ({ id, nonce: f.nonce + 1 })); setTab('read') }

  return <div className={'mapp ' + (native ? 'native' : 'preview')}>
    {noServer && <button className="mbanner" onClick={() => setTab('settings')}>尚未配置电脑端地址，点此设置 →</button>}
    <div className="mcontent">
      <div className="mtabpane" hidden={tab !== 'class'}>
        <ClassTab {...props} onOpenRead={openRead} onSettings={() => setTab('settings')} active={tab === 'class'} />
      </div>
      <div className="mtabpane" hidden={tab !== 'docs'}>
        <DocsTab {...props} onRead={openRead} />
      </div>
      <div className="mtabpane" hidden={tab !== 'read'}>
        <ReadTab {...props} focus={focus.id} focusNonce={focus.nonce} />
      </div>
      <div className="mtabpane" hidden={tab !== 'settings'}>
        <SettingsTab {...props} />
      </div>
    </div>
    <nav className="mnav" aria-label="主导航">{TABS.map(({ key, label, icon: Icon }) => (
      <button key={key} className={tab === key ? 'on' : ''} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}><Icon /><span>{label}</span></button>
    ))}</nav>
  </div>
}

function Highlighted({ text, terms }: { text: string; terms?: LiveTerm[] }) {
  const words = useMemo(() => {
    const set = new Set<string>()
    for (const term of terms || []) { const w = (term.en || '').trim(); if (w) set.add(w) }
    return Array.from(set).sort((a, b) => b.length - a.length)
  }, [terms])
  if (!words.length || !text) return <p className="mtrans">{text || '暂无英译'}</p>
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  let re: RegExp
  try { re = new RegExp('(' + escaped.join('|') + ')', 'gi') } catch { return <p className="mtrans">{text}</p> }
  const lower = new Set(words.map((w) => w.toLowerCase()))
  const parts = text.split(re)
  return <p className="mtrans">{parts.map((part, i) => (
    lower.has(part.toLowerCase()) ? <mark className="mterm" key={i}>{part}</mark> : <span key={i}>{part}</span>
  ))}</p>
}

function statusCopy(status: string): string {
  if (status === 'confirmed') return '已确认'
  if (status === 'pending') return '待确认'
  return '暂无对应'
}

function LiveCard({ row, onOpen, onDelete, deleting }: { row: Entry; onOpen: (id: string) => void; onDelete: (id: string) => void; deleting: boolean }) {
  const [showLiteral, setShowLiteral] = useState(false)
  const result = row.result
  const live = result?.live
  const hit = result?.candidates?.[0]
  const status = result?.status || 'unmatched'
  const label = statusCopy(status)
  const backfilled = Boolean(live?.backfilled)
  const academic = live?.academic_translation || ''
  const literal = live?.literal_translation || ''
  const liveError = live?.error
  const rawReason = result?.reason || ''
  const pendingWhy = /未通过原文核验|候选选择/.test(rawReason)
    ? '找到教材候选，但引文未通过原文核验；保留待核实，不当作已确认。'
    : rawReason || '需要更多上下文确认。'

  return <article className={'mlivecard ' + status}>
    <header className="mlchead">
      <span className="mlctime">{clock(row.time)}</span>
      <span className={'mlcstatus ' + status}><i className={'mdot ' + status} />{label}</span>
      {backfilled && <span className="mlcbackfill">后文回填</span>}
      {hit && status === 'confirmed' && <span className="mlcpage">p.{hit.page}</span>}
      <button className="mlcdel" disabled={deleting} aria-label={'删除这条记录：' + (row.text || '').slice(0, 20)} title="删除这条记录" onClick={() => onDelete(row.id)}><Trash2 /></button>
    </header>
    <p className="mlczh">{row.text || '（未识别到语音）'}</p>
    {academic
      ? <><div className="mlctranslabel"><Languages />学术英译</div><Highlighted text={academic} terms={live?.key_terms} /></>
      : liveError
        ? <div className="mlctranslabel muted">英译暂不可用：{liveError}</div>
        : live ? <div className="mlctranslabel muted">译文生成中或暂无译文</div> : null}
    <div className={'mlcanchor anchor-' + status}>
      <div className="mlcanchortop">
        <i className={'mdot ' + status} />
        <b>{status === 'confirmed' ? (hit?.concept || result?.relation || '教材锚点') : status === 'pending' ? '待核实教材原话' : '未找到对应教材原文'}</b>
        {status === 'confirmed' && hit?.chapter && <em>{hit.chapter}</em>}
      </div>
      {status === 'confirmed' && hit
        ? <p className="mlcquote">「{trimQuote(hit.quote, 90)}」</p>
        : status === 'pending' && hit
          ? <p className="mlchint">候选 p.{hit.page}：{trimQuote(pendingWhy, 110)}</p>
          : <p className="mlchint">{trimQuote(result?.reason || (live ? '当前教材没有足够线索，不强行对应。' : '等待翻译与教材对齐…'), 110)}</p>}
      {result?.confusable_concepts?.length ? <p className="mlcconfuse">易混：{result.confusable_concepts.join('、')}</p> : null}
      {backfilled && result?.backfill_update?.reason ? <p className="mlcbackfilled">回填依据：{trimQuote(result.backfill_update.reason, 90)}</p> : null}
      <div className="mlcactions">
        <button onClick={() => onOpen(row.id)}><BookOpen />原文与证据<ChevronRight /></button>
        {literal && <button onClick={() => setShowLiteral((v) => !v)} aria-expanded={showLiteral}>
          <Languages />{showLiteral ? '收起直译' : '普通直译'}{showLiteral ? <ChevronUp /> : <ChevronDown />}
        </button>}
      </div>
      {literal && showLiteral && <div className="mlclit"><span>普通直译 · 仅作字面对照</span><p>{literal}</p></div>}
    </div>
  </article>
}

function ClassTab(props: Props & { onOpenRead: (id: string) => void; onSettings: () => void; active: boolean }) {
  const { state, online, paused, pause, send, name, cid, refresh, toast, conn } = props
  const native = Capacitor.isNativePlatform()
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'stopping'>('idle')
  const [startedAt, setStartedAt] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const [bars, setBars] = useState<number[]>(emptyBars)
  const [error, setError] = useState('')
  const [manual, setManual] = useState('')
  const lastManualRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })
  const [deletingId, setDeletingId] = useState('')
  const [showManual, setShowManual] = useState(false)
  const [liveItems, setLiveItems] = useState<Entry[]>([])
  const [pending, setPending] = useState(0)
  const [failed, setFailed] = useState(0)
  const [flushing, setFlushing] = useState(false)
  const [shots, setShots] = useState<Shot[]>([])
  const [importing, setImporting] = useState(false)
  const handleRef = useRef<LiveCaptureHandle | null>(null)
  const sessionRef = useRef('')
  const cidRef = useRef(cid)
  const flushingRef = useRef(false)
  const mountedRef = useRef(true)
  const pumpRef = useRef<() => Promise<void>>(() => Promise.resolve())
  const feedRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const cameraRef = useRef<HTMLInputElement>(null)
  cidRef.current = cid

  async function refreshPending() {
    try {
      const [p, f] = await Promise.all([pendingCount(cidRef.current), failedCount(cidRef.current)])
      if (mountedRef.current) { setPending(p); setFailed(f) }
    } catch { /* IndexedDB 不可用时不影响录音 */ }
  }
  async function pump() {
    if (!mountedRef.current || flushingRef.current || paused || !online) return
    flushingRef.current = true
    setFlushing(true)
    try {
      await flushLive(cidRef.current, (event) => {
        if (!mountedRef.current) return
        setLiveItems((prev) => {
          const map = new Map(prev.map((e) => [e.id, e]))
          map.set(event.id, event)
          return Array.from(map.values())
        })
        void refresh().catch(() => { /* 错误由全局连接状态统一展示 */ })
        void refreshPending()
      })
      if (mountedRef.current) await refresh().catch(() => {})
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
    // 仅在 App 卸载时停止采集；切页使用隐藏面板，不触发这里。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (online && !paused) void pumpRef.current() }, [online, paused, cid])
  useEffect(() => {
    const id = window.setInterval(() => { if (online && !paused) void pumpRef.current() }, 3000)
    return () => window.clearInterval(id)
  }, [online, paused])
  useEffect(() => {
    if (phase !== 'recording') return
    const id = window.setInterval(() => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000))), 250)
    return () => window.clearInterval(id)
  }, [phase, startedAt])

  const liveFeed = useMemo(() => {
    const map = new Map<string, Entry>()
    for (const entry of state.events) {
      const isFeedStep = (entry.kind === 'audio' || entry.kind === 'text' || entry.kind === 'question') && entry.result
      if (isFeedStep && entry.state !== 'skipped') map.set(entry.id, entry)
    }
    for (const entry of liveItems) {
      const prev = map.get(entry.id)
      if (!prev || (entry.revision || 0) > (prev.revision || 0)) map.set(entry.id, entry)
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time).slice(-60)
  }, [state.events, liveItems])
  useEffect(() => {
    if (phase === 'recording' || phase === 'stopping') followRef.current = true
    const el = feedRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [liveFeed, phase])

  async function start() {
    if (phase !== 'idle') return
    setError(''); setPhase('starting')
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
          void enqueueChunk(cidRef.current, sessionRef.current, chunk).then(async () => {
            if (!mountedRef.current) return
            await refreshPending(); void pumpRef.current()
          }).catch((err: Error) => { if (mountedRef.current) setError('分块保存失败：' + err.message) })
        },
        onState: (recording, reason) => {
          if (recording) return
          if (mountedRef.current) {
            handleRef.current = null
            setPhase('idle'); setStartedAt(0); setSeconds(0); setBars(emptyBars())
            if (reason === 'app_paused') toast('App 退到后台，已自动收句；已录制内容会保留并补传')
            else if (reason === 'capture_error') setError('麦克风采集中断，请检查是否被其他应用占用')
          }
          void pumpRef.current()
        },
        onError: (message) => { if (mountedRef.current) { setError(message); toast(message) } },
      })
      if (!mountedRef.current) { handle.dispose(); return }
      handleRef.current = handle
      setStartedAt(Date.now()); setSeconds(0); setPhase('recording'); followRef.current = true; setError('')
      void refreshPending()
    } catch (err) {
      if (!mountedRef.current) return
      setPhase('idle'); handleRef.current = null
      const e = err as Error
      if (e.name === 'MicPermissionError' || /权限|permission/i.test(e.message || '')) {
        setError('麦克风权限被拒：请允许授权；若已永久拒绝，到 系统设置 → 应用 → 知锚 → 权限 中开启录音后重试')
      } else if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
        setError('麦克风权限被拒：请在浏览器地址栏允许使用麦克风后重试')
      } else setError('无法开始录音：' + (e.message || e.name || '未知错误'))
    }
  }
  async function stop() {
    if (phase !== 'recording') return
    setPhase('stopping')
    const handle = handleRef.current
    if (!handle) { setPhase('idle'); return }
    try { await handle.stop() } catch (err) { setError('停止录音时出错：' + errText(err)) }
    finally {
      handle.dispose()
      if (handleRef.current === handle) handleRef.current = null
      if (mountedRef.current) { setPhase('idle'); setStartedAt(0); setSeconds(0); setBars(emptyBars()) }
      void refreshPending().then(() => pumpRef.current())
    }
  }
  function toggleRecord() { if (phase === 'idle') void start(); else if (phase === 'recording') void stop() }
  async function submitManual() {
    const text = manual.trim()
    if (!text) return
    const now = Date.now()
    if (lastManualRef.current.text === text && now - lastManualRef.current.at < 8000) {
      toast('这句话刚提交过，请稍等处理结果'); return
    }
    lastManualRef.current = { text, at: now }
    if (!sessionRef.current) sessionRef.current = newLiveSession()
    try {
      await enqueueText(cidRef.current, sessionRef.current, text, Date.now())
      setManual(''); setShowManual(false); await refreshPending(); void pumpRef.current()
    } catch (err) { setError('保存失败：' + errText(err)) }
  }
  async function removeLive(id: string) {
    if (deletingId) return
    if (typeof window !== 'undefined' && !window.confirm('删除这条课堂记录？删除后不可恢复。')) return
    setDeletingId(id)
    try {
      const res = await deleteEvent(cidRef.current, id)
      setLiveItems((prev) => prev.filter((e) => e.id !== id))
      await refresh().catch(() => { /* 全局连接状态会提示刷新失败 */ })
      toast(res.reverted?.length ? '已删除；' + res.reverted.length + ' 条依赖它的回填已退回待核实' : '已删除这条记录')
    } catch (err) { toast('删除失败：' + errText(err)) }
    finally { if (mountedRef.current) setDeletingId('') }
  }
  async function uploadPhoto(blob: Blob, preview?: string) {
    const url = preview || (typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : '')
    setShots((list) => [...list, { url, status: '上传中' }])
    try {
      await send('photo', '板书照片', blob)
      setShots((list) => list.map((s) => (s.url === url ? { ...s, status: '已同步' } : s)))
    } catch (error) {
      setShots((list) => list.map((s) => (s.url === url ? { ...s, status: '待补传' } : s)))
      toast('板书暂存本地，联网后自动补传')
    }
  }
  async function shot() {
    if (native) {
      try {
        const photo = await Camera.getPhoto({ resultType: CameraResultType.DataUrl, source: CameraSource.Camera, quality: 70 })
        if (!photo.dataUrl) throw new Error('未获取到照片数据')
        const blob = await (await fetch(photo.dataUrl)).blob()
        await uploadPhoto(blob, photo.dataUrl)
      } catch (e) {
        const err = e as Error
        if (!/cancel/i.test(err.message)) toast('拍照失败：' + (err.message || err.name))
      }
    } else cameraRef.current?.click()
  }
  async function importAudio(file?: File) {
    if (!file) return
    if (file.size > 3_800_000) { setError('课堂导入音频需小于约 4 MB；更大的文件请使用桌面端采集。'); return }
    setImporting(true); setError('')
    try {
      if (!sessionRef.current) sessionRef.current = newLiveSession()
      await enqueueChunk(cidRef.current, sessionRef.current, {
        blob: file, mime: file.type || 'audio/webm', startedAt: Date.now(), seq: Date.now() % 1_000_000, durationMs: 0,
      })
      await refreshPending(); void pumpRef.current(); toast('音频已加入转写队列')
    } catch (e) { setError('音频导入失败：' + errText(e)) } finally { setImporting(false) }
  }

  const recording = phase === 'recording'
  const connLabel = paused ? '已暂停同步' : online ? '在线' : conn === 'checking' ? '连接中' : '离线'
  const statusClick = () => { if (online || paused) pause(!paused); else props.onSettings() }
  const recentContext = [...liveFeed].reverse().find((entry) => (entry.kind === 'text' || entry.kind === 'audio') && entry.text && Date.now() - entry.time < 180_000)
  return <div className="mtab mclass">
    <header className="mtabhead">
      <div className="mheadtitle"><small><Sparkles />知锚 · 智能课堂</small><b>{name}</b></div>
      <button className={'mstatuschip ' + (online && !paused ? 'is-online' : '')} onClick={statusClick} title={online ? (paused ? '暂停同步，点击恢复' : '点击暂停同步') : '点击到「我的」检查连接'}>
        {online && !paused ? <Wifi /> : <WifiOff />}<span>{connLabel}</span>
      </button>
    </header>
    <section className="mrecstage">
      <div className="mrecmeta"><span><Sparkles />当前课堂</span><span>{recording ? '实时整理中' : 'AI 随堂整理'}</span></div>
      <div className="mrectop">
        <output className="mtimer" aria-label="录音时长">{fmtDuration(seconds)}</output>
        <div className="mrecstate">
          <span className={'mstate' + (recording ? ' live' : '')}>
            {recording && <i className="mpulse" />}
            {recording ? '正在听记' : phase === 'starting' ? '正在开启麦克风…' : phase === 'stopping' ? '正在收句…' : '准备开始'}
          </span>
          <small>{recording ? (flushing ? '边听边整理，请继续讲课' : '停顿会自动分句，说完即可看到译文') : '轻点麦克风，开始实时听记'}</small>
        </div>
      </div>
      <div className="mwave" aria-hidden="true">{bars.map((b, i) => (
        <i key={i} style={{ height: Math.max(4, Math.round(4 + b * 38)) + 'px' }} className={recording ? 'on' : ''} />
      ))}</div>
    </section>
    {error && <div className="mrecnote error" role="alert">{error}</div>}
    <div className="mrecbar">
      <button className="mact mact-no" onClick={() => void send('question', '没听懂 · 待回顾', undefined, undefined, recentContext?.id).then(() => toast(recentContext ? '已记到「回看」，会带上刚才那句原话' : '已记到「回看」；这次没有可关联的课堂原话')).catch((e: Error) => setError(e.message))}><Bookmark /><span>没听懂</span></button>
      <button className={'mrecbtn' + (recording ? ' stop' : '')} disabled={phase === 'starting' || phase === 'stopping'} onClick={toggleRecord} aria-label={recording ? '停止录音' : '开始录音'}>
        {phase === 'starting' || phase === 'stopping' ? <Loader className="mspin" /> : recording ? <Square /> : <Mic />}
      </button>
      <button className="mact mact-photo" onClick={() => void shot()}><CameraIcon /><span>拍板书</span></button>
    </div>
    <div className="mchips">
      <label className={'mchip' + (importing ? ' isbusy' : '')}><FileAudio />{importing ? '正在导入…' : '导入音频'}<input hidden type="file" accept="audio/*" disabled={importing} onChange={(e) => {
        const f = e.target.files?.[0]; if (f) void importAudio(f); e.target.value = ''
      }} /></label>
      <button className="mchip" onClick={() => setShowManual((v) => !v)}><Keyboard />{showManual ? '收起输入' : '手动输入'}</button>
      {(pending > 0 || failed > 0 || flushing) && <span className={'mqueuebadge' + (!online || paused ? ' off' : '')}>
        {flushing ? '正在整理…' : (failed > 0 ? '待传 ' + pending + ' · 失败 ' + failed : '待传 ' + pending)}
      </span>}
    </div>
    <input ref={cameraRef} hidden type="file" accept="image/*" capture="environment" onChange={(e) => {
      const f = e.target.files?.[0]; if (f) void uploadPhoto(f, URL.createObjectURL(f)); e.target.value = ''
    }} />
    {showManual && <div className="manualrow"><Keyboard /><input value={manual} placeholder="输入课堂原话…" aria-label="手动输入课堂原话" maxLength={2000} onChange={(e) => setManual(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submitManual() }} /><button disabled={!manual.trim()} onClick={() => { void submitManual() }}>提交</button></div>}
    {shots.length > 0 && <div className="mgallery">{shots.map((s, i) => <figure key={i}><img src={s.url} alt="板书" /><figcaption className={s.status === '待补传' ? 'bad' : ''}>{s.status}</figcaption></figure>)}</div>}
    <div className="mlivehead">
      <div><span className="mlivetitle"><Sparkles />课堂流</span><small>{liveFeed.length ? '最近 ' + liveFeed.length + ' 条' : ''}</small></div>
      <small>{online && !paused ? '中文原话 · 英译 · 教材锚点' : '离线照常记录，联网后自动补传'}</small>
    </div>
    <div className="mlivefeed" ref={feedRef} onScroll={(e) => {
      const el = e.currentTarget
      followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
    }}>
      {liveFeed.map((row) => <LiveCard key={row.id} row={row} onOpen={props.onOpenRead} onDelete={(id) => { void removeLive(id) }} deleting={deletingId === row.id} />)}
      {!liveFeed.length && <Empty title="开始第一节课">点击麦克风开始实时听记；也可以导入音频或输入课堂原话。没听懂的会留到「回看」。</Empty>}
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
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [courseFile, setCourseFile] = useState<File | null>(null)
  async function reload(showSpinner = false) {
    if (showSpinner) setLoading(true)
    try {
      const [d, s, g] = await Promise.all([getDocuments(cid), getSessions(cid), getGraph(cid)])
      setDocs(d.documents); setSessions(s.sessions); setGraph(g)
      setError(''); setLoading(false)
    } catch (e) { setError('资料加载失败：' + errText(e)); setLoading(false) }
  }
  useEffect(() => { void reload(true); setJob(null); setExpanded('') }, [cid])
  async function upload(file?: File) {
    if (!file || busy) return
    setBusy('upload')
    try {
      const r = await uploadDocument(cid, file, role) as { job_id?: number; status?: string }
      if (r.status === 'exists') { toast('相同文件已存在，已跳过重复解析'); await reload(); return }
      let cur: Job | null = null
      for (let i = 0; i < 150; i += 1) {
        cur = await getJob(r.job_id as number); setJob(cur)
        if (cur.status === 'success' || cur.status === 'failed') break
        await new Promise((z) => setTimeout(z, 600))
      }
      if (cur?.status === 'success') { toast('资料解析完成'); await reload() }
      else toast('解析失败：' + (cur?.error || '未知错误'))
    } catch (e) { toast('上传失败：' + errText(e)) } finally { setBusy('') }
  }
  async function createCourse() {
    if (!newName.trim() || !courseFile) { toast('请填写课程名并选择 PDF'); return }
    if (busy) return
    setBusy('course')
    const data = new FormData(); data.set('name', newName.trim()); data.set('file', courseFile)
    try {
      const id = await api('courses', data)
      toast('课程已创建'); setNewName(''); setCourseFile(null); await props.refresh()
    } catch (e) { toast('创建失败：' + errText(e)) } finally { setBusy('') }
  }
  async function newSession() {
    if (busy) return
    setBusy('session')
    try { await createSession(cid, '课次 ' + new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })); await reload(); toast('已新建课次') }
    catch (e) { toast('新建失败：' + errText(e)) } finally { setBusy('') }
  }
  async function stopSession(id: number) {
    if (busy) return
    setBusy('session')
    try { await endSession(id); await reload(); toast('已结束课次') } catch (e) { toast('结束失败：' + errText(e)) } finally { setBusy('') }
  }
  const pageToEvent = (page: string) => props.state.events.find((e) => e.result?.candidates.some((c) => String(c.page) === page))
  const activeSessions = sessions.filter((s) => s.status === 'active')
  const graphSource = graph?.source === 'llm_extracted' ? '模型抽取' : '共现统计（尚未核实）'
  const roleStats = [
    { key: 'textbook', label: '教材', icon: BookOpen, tone: 'mint' },
    { key: 'slides', label: '课件', icon: Layers3, tone: 'blue' },
    { key: 'handout', label: '讲义', icon: NotebookText, tone: 'violet' },
    { key: 'glossary', label: '词表', icon: Languages, tone: 'amber' },
  ] as const
  return <div className="mtab">
    <header className="mpagehead">
      <div className="mpageheadtext"><small><Library />课程知识中心</small><h1>资料</h1><p>整理教材与课件，让知识彼此相连</p></div>
      <div className="mheadart mheadart-docs" aria-hidden="true"><Library /></div>
    </header>
    <section className="mstats" aria-label="当前课程资料概览">
      {roleStats.map(({ key, label, icon: Icon, tone }) => <div className={'mstat tone-' + tone} key={key}>
        <span className="mstaticon"><Icon /></span>
        <b>{docs.filter((d) => d.doc_role === key).length}</b>
        <small>{label}</small>
      </div>)}
    </section>
    {error && <div className="merror" role="alert"><AlertTriangle /><span>{error}</span><button onClick={() => void reload(true)}>重试</button></div>}
    <section className="mcard">
      <h3><span className="mh3ico mint"><FolderPlus /></span>创建新课程</h3>
      <div className="mformrow">
        <input value={newName} placeholder="课程名称" aria-label="课程名称" maxLength={60} onChange={(e) => setNewName(e.target.value)} />
        <label className="mfilebtn"><UploadCloud />{courseFile ? '更换 PDF' : '选择 PDF'}<input hidden type="file" accept="application/pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) { if (f.size > 30_000_000) { toast('请选择 30 MB 以内的 PDF'); e.target.value = ''; return } setCourseFile(f); if (!newName) setNewName(f.name.replace(/\.pdf$/i, '')) } }} /></label>
      </div>
      {courseFile && <p className="mfilename">{courseFile.name}</p>}
      <button className="mprimary" disabled={busy === 'course' || !courseFile || !newName.trim()} onClick={() => void createCourse()}>{busy === 'course' ? '正在导入…' : <><span>创建并导入</span><ChevronRight /></>}</button>
    </section>
    <section className="mcard">
      <h3><span className="mh3ico mint"><UploadCloud /></span>添加资料到当前课程</h3>
      <div className="roleseg">{Object.entries({ textbook: '教材', slides: '课件', handout: '讲义', glossary: '词表' }).map(([k, l]) => <button key={k} className={role === k ? 'active' : ''} aria-pressed={role === k} onClick={() => setRole(k)}>{l}</button>)}</div>
      <label className={'mdrop' + (busy === 'upload' ? ' isbusy' : '')}><UploadCloud /><b>{busy === 'upload' ? '正在解析…' : '选择或拖入资料'}</b><small>PDF / PPTX / DOCX / MD / TXT / CSV · ≤ 50 MB</small><input hidden disabled={!!busy} type="file" accept=".pdf,.pptx,.docx,.md,.txt,.csv" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} /></label>
      {job && <div className="mjob"><div className="mjobtop"><span>{job.stage || '解析'} · {job.progress_pct}%</span><small>{job.status === 'failed' ? (job.error || '失败') : '请稍候'}</small></div><div className="track"><i style={{ width: job.progress_pct + '%' }} /></div></div>}
      <div className="doclist">{docs.map((d) => <div className="docrow" key={d.id}><span className="mdocico"><FileText /></span><div><b>{d.filename}</b><small>{d.page_count} 页 · {d.file_type}{d.is_scanned ? ' · 可能是扫描件' : ''}</small></div>{d.is_scanned ? <AlertTriangle className="warnicon" /> : null}</div>)}{!docs.length && !loading && <p className="memptytip">还没有资料，上传第一份教材开始构建知识库。</p>}</div>
    </section>
    <section className="mcard">
      <h3><span className="mh3ico blue"><CalendarDays /></span>课次</h3>
      <div className="msessionlist">
        {sessions.map((s) => <div className="msession" key={s.id}><i className={'msessiondot ' + s.status} /><span>{s.title}</span><small className={'msessionstate ' + s.status}>{s.status === 'active' ? '进行中' : '已结束'}</small>{s.status === 'active' && <button className="mghostbtn" disabled={busy === 'session'} onClick={() => void stopSession(s.id)}>结束</button>}</div>)}
        {!sessions.length && <small className="muted">暂无课次。</small>}
      </div>
      <button className="mghostbtn" disabled={busy === 'session'} onClick={() => void newSession()}><Plus />新建课次</button>
      {activeSessions.length > 1 && <p className="mhint">有 {activeSessions.length} 个课次同时在进行，可在桌面端整理。</p>}
    </section>
    <section className="mcard">
      <h3><span className="mh3ico violet"><Sparkles /></span>概念脉络 <span className="msofttag">{graphSource}</span></h3>
      {loading ? <p className="muted">正在加载…</p> : !graph?.nodes.length ? <p className="muted">解析教材后会在这里整理概念关系。</p> : graph.nodes.slice(0, 20).map((n) => {
        const open = expanded === String(n.id)
        const target = n.page_or_slide ? pageToEvent(n.page_or_slide) : undefined
        return <div key={n.id} className="mnode">
          <button aria-expanded={open} onClick={() => setExpanded(open ? '' : String(n.id))}><span><b>{n.canonical_name}</b><small>提及 {n.mention_count} · 确认 {n.confirmed_count}{n.confused_count ? ' · 疑问 ' + n.confused_count : ''}</small></span><ChevronDown className={open ? 'rot' : ''} /></button>
          {open && <div className="mnodedetail">
            {graph.edges.filter((e) => e.source_node_id === n.id || e.target_node_id === n.id).map((e) => {
              const other = graph.nodes.find((x) => x.id === (e.source_node_id === n.id ? e.target_node_id : e.source_node_id))
              const type = ({ prerequisite: '前置', part_of: '包含', related: '相关', contrast: '易混对比' } as Record<string, string>)[e.edge_type] || e.edge_type
              return <div key={e.id} className="grayline"><span>{type}</span>{other?.canonical_name}</div>
            })}
            {target ? <button className="mchip" onClick={() => props.onRead(target.id)}>查看相关课堂记录 <ChevronRight /></button> : <small className="muted">还没有对应的课堂记录</small>}
          </div>}
        </div>
      })}
    </section>
  </div>
}

function ConfusionDetail({ conf, events, onOpen, toast }: {
  conf?: ConfusionRow; events: Entry[]; onOpen: (id: string) => void; toast: Props['toast']
}) {
  const snap = useMemo(() => readSnapshot(conf), [conf])
  const [mastered, setMastered] = useState(conf?.mastered === 1)
  const [note, setNote] = useState(conf?.note || '')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setMastered(conf?.mastered === 1)
    setNote(conf?.note || '')
  }, [conf?.id, conf?.mastered, conf?.note])
  const cand = snap.candidates?.[0]
  const contextEvent = events.find((entry) => entry.id === snap.context_event_id)
  async function toggleMastered() {
    if (!conf || busy) return
    setBusy(true)
    try {
      const saved = await patchConfusion(conf.id, { mastered: mastered ? 0 : 1 })
      setMastered(saved.mastered === 1)
      toast(saved.mastered === 1 ? '已标记为掌握；掌握状态只保存在你的复盘里' : '已撤销“已掌握”，回到待掌握')
    } catch (e) { toast('保存失败：' + errText(e)) } finally { setBusy(false) }
  }
  async function saveNote() {
    if (!conf || busy) return
    setBusy(true)
    try {
      const saved = await patchConfusion(conf.id, { note })
      setNote(saved.note || '')
      toast('复盘笔记已保存')
    } catch (e) { toast('保存失败：' + errText(e)) } finally { setBusy(false) }
  }
  return <div className="mconfdetail">
    {snap.text
      ? <p className="mreadtext">{snap.text}</p>
      : <p className="mconfempty">这条“没听懂”还没有关联到具体课堂原话。可以回看当时最近的记录，或在回看里直接写下疑问。</p>}
    {cand?.quote && <div className="manchor">
      <small>当时的{snap.status === 'confirmed' ? '已确认教材原文' : '待核实候选'} · p.{cand.page ?? '—'}{cand.chapter ? ' · ' + cand.chapter : ''}</small>
      <blockquote className="quote">「{cand.quote}」</blockquote>
    </div>}
    {!conf && <p className="mhint">正在读取疑问记录…</p>}
    {conf && <>
      {contextEvent && <div className="minline"><button className="mghostbtn" onClick={() => onOpen(contextEvent.id)}>回看当时的原句 <ChevronRight /></button></div>}
      <div className="mconfstatus">
        <span className={'mconfok' + (mastered ? ' on' : '')}>{mastered ? '已掌握' : '待掌握'}</span>
        {conf.resolved_by_backfill === 1 && <span className="tag">后文补充后已能解释</span>}
        <button className="mghostbtn" disabled={busy} onClick={() => void toggleMastered()}><Check />{mastered ? '撤销已掌握' : '标记已掌握'}</button>
      </div>
      <div className="mconfnote">
        <label htmlFor={'mconfnote-' + conf.id}>我的理解 / 复盘</label>
        <textarea id={'mconfnote-' + conf.id} rows={2} maxLength={1000} value={note} placeholder="写一句：我当时卡在哪？" onChange={(e) => setNote(e.target.value)} />
        <button className="mghostbtn" disabled={busy || note === (conf.note || '')} onClick={() => void saveNote()}>{busy ? '正在保存…' : '保存笔记'}</button>
      </div>
    </>}
  </div>
}

function ReadTab(props: Props & { focus: string; focusNonce: number }) {
  const { state, cid, toast, refresh } = props
  const [sub, setSub] = useState<'timeline' | 'text' | 'evidence'>('timeline')
  const [selected, setSelected] = useState('')
  const [cand, setCand] = useState(0)
  const [compare, setCompare] = useState<CompareResult | null>(null)
  const [cmpBusy, setCmpBusy] = useState(false)
  const [cmpError, setCmpError] = useState('')
  const [deleting, setDeleting] = useState('')
  const [timelineFilter, setTimelineFilter] = useState<'all' | 'confirmed' | 'pending' | 'marked'>('all')
  const [query, setQuery] = useState('')
  const [confusions, setConfusions] = useState<ConfusionRow[]>([])
  useEffect(() => {
    let live = true
    getConfusions(cid).then((res) => { if (live) setConfusions(res.confusions) }).catch(() => { /* 疑问区加载失败不挡住课堂回看 */ })
    return () => { live = false }
  }, [cid, state.events.length])
  const snapshotBy = useMemo(() => new Map(confusions.map((item) => [item.utterance_id, readSnapshot(item)])), [confusions])
  useEffect(() => { setSelected(props.focus || state.events.at(-1)?.id || ''); setSub(props.focus ? 'text' : 'timeline'); setCand(0); setCompare(null); setCmpError('') }, [props.focus, props.focusNonce])
  useEffect(() => { setCand(0); setCompare(null); setCmpError('') }, [selected])
  const row = state.events.find((e) => e.id === selected) || state.events.at(-1)
  const result = row?.result
  const hit = result?.candidates?.[cand] || result?.candidates?.[0]
  const live = result?.live
  const keyword = query.trim().toLowerCase()
  const rows = [...state.events].reverse().filter((e) => {
    if (timelineFilter === 'all') return true
    if (timelineFilter === 'marked') return e.kind === 'question' || e.kind === 'mark'
    return e.result?.status === timelineFilter
  }).filter((e) => {
    if (!keyword) return true
    const snap = snapshotBy.get(e.id)
    const text = [
      e.text, e.kind === 'photo' ? '板书照片' : '', snap?.text, e.result?.candidates?.[0]?.concept, e.result?.candidates?.[0]?.chapter,
    ].filter(Boolean).join(' ').toLowerCase()
    return text.includes(keyword)
  })
  async function openCompare() {
    if (!row || cmpBusy) return
    setCmpBusy(true); setCmpError('')
    try { setCompare(await compareSentence(cid, { utterance_id: row.id, text: row.text })) }
    catch (e) { setCmpError('对照暂不可用：' + errText(e)); toast('对照生成失败') }
    finally { setCmpBusy(false) }
  }
  async function removeRow(id: string) {
    if (deleting) return
    if (typeof window !== 'undefined' && !window.confirm('删除这条课堂记录？删除后不可恢复。')) return
    setDeleting(id)
    try {
      const res = await deleteEvent(cid, id)
      if (selected === id) setSelected('')
      await refresh().catch(() => { /* 全局连接状态会提示刷新失败 */ })
      toast(res.reverted?.length ? '已删除；' + res.reverted.length + ' 条依赖它的回填已退回待核实' : '已删除这条记录')
    } catch (e) { toast('删除失败：' + errText(e)) }
  finally { setDeleting('') }
  }
  return <div className="mtab">
    <header className="mpagehead">
      <div className="mpageheadtext"><small><BookOpen />课堂回看</small><h1>回看</h1><p>每一次记录，都成为知识</p></div>
      <div className="mheadart mheadart-read" aria-hidden="true"><BookOpen /></div>
    </header>
    <div className="subtabs" role="tablist" aria-label="回看内容">{[['timeline', '时间轴'], ['text', '教材原文'], ['evidence', '证据与对照']].map(([k, l]) => <button key={k} role="tab" aria-selected={sub === k} className={sub === k ? 'active' : ''} onClick={() => setSub(k as typeof sub)}>{l}</button>)}</div>
    {sub === 'timeline' && <>
      <div className="msearch">
        <Search />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索课堂原话或知识点" aria-label="搜索课堂记录" inputMode="search" />
        {query && <button type="button" className="msearchclear" aria-label="清除搜索" onClick={() => setQuery('')}>×</button>}
      </div>
      <div className="mfilter" role="group" aria-label="筛选课堂记录">{[['all', '全部'], ['confirmed', '已确认'], ['pending', '待确认'], ['marked', '没听懂']].map(([k, l]) => <button key={k} className={timelineFilter === k ? 'active' : ''} onClick={() => setTimelineFilter(k as typeof timelineFilter)}>{l}</button>)}</div>
      <div className="mfeed">{rows.length ? rows.map((e) => {
        const isQuestion = e.kind === 'question' || e.kind === 'mark'
        const questionText = snapshotBy.get(e.id)?.text || (e.text && !e.text.startsWith('没听懂') ? e.text : '没听懂（待关联课堂原话）')
        return <button className={'mfeedrow ' + (e.id === selected ? 'active' : '')} key={e.id} onClick={() => { setSelected(e.id); setSub('text') }}>
          <i className={'dot ' + (isQuestion ? 'mark' : e.result?.status || 'unmatched')} />
          <div><span>{isQuestion ? questionText : e.kind === 'photo' ? '板书照片' : (e.text || '（无文字）')}</span><small>{clock(e.time)} · {isQuestion ? '没听懂' : e.kind === 'photo' ? '照片' : e.result ? labels[e.result.status] : '处理中'}</small></div>
          <ChevronRight />
        </button>
      }) : <Empty title={keyword ? '没有找到匹配记录' : '还没有记录'}>{keyword ? '换个关键词，或清除搜索看看全部记录。' : timelineFilter === 'all' ? '上课时点麦克风开始听记，记录会出现在这里。' : '这个筛选下暂时没有记录。'}</Empty>}</div>
    </>}
    {sub === 'text' && (!row ? <Empty title="还没有课堂记录">先去「上课」开始第一节课吧。</Empty>
      : <div className="mcard mreadcard">
        <div className="mreadmeta"><span>{clock(row.time)} · {row.kind === 'question' || row.kind === 'mark' ? '没听懂' : row.kind === 'photo' ? '板书照片' : '课堂原话'}</span>{result && <span className={'pill ' + result.status}>{labels[result.status]}</span>}</div>
        {row.kind === 'question' || row.kind === 'mark'
          ? <ConfusionDetail conf={confusions.find((item) => item.utterance_id === row.id)} events={state.events} toast={toast} onOpen={(id) => { setSelected(id); setCand(0); setCompare(null); setCmpError('') }} />
          : <>
            <p className="mreadtext">{row.text || '（无文字）'}</p>
            {live?.academic_translation && <div className="mlcblock"><div className="mlctranslabel"><Languages />学术英译</div><Highlighted text={live.academic_translation} terms={live.key_terms} /></div>}
            {live?.literal_translation && <details className="mlclit read"><summary>普通直译（仅作字面对照）</summary><p>{live.literal_translation}</p></details>}
            {result?.status === 'confirmed' && hit
              ? <><div className="manchor"><small>教材原文 · p.{hit.page}{hit.chapter ? ' · ' + hit.chapter : ''}</small><blockquote className="quote">「{hit.quote}」</blockquote></div><div className="minline"><button className="mprimary" onClick={() => setSub('evidence')}>查看对齐依据 <ChevronRight /></button></div></>
              : result?.status === 'pending' && hit
                ? <><div className="manchor"><small>待核实候选 · p.{hit.page}{hit.chapter ? ' · ' + hit.chapter : ''} · 尚未通过原文核验</small><blockquote className="quote">「{hit.quote}」</blockquote></div><div className="minline"><button className="mghostbtn" onClick={() => setSub('evidence')}>查看核对过程 <ChevronRight /></button></div></>
                : <p className="mhint">{result?.reason || (live ? '这句话暂未在教材中找到可靠对应。' : '处理完成后会显示翻译与对齐结果。')}</p>}
          </>}
        {row.kind !== 'photo' && <div className="mreaddanger"><button className="mghostbtn" disabled={deleting === row.id} onClick={() => void removeRow(row.id)}><Trash2 />{deleting === row.id ? '正在删除…' : '删除这条记录'}</button></div>}
      </div>)}
    {sub === 'evidence' && (!row || !result ? <Empty title="还没有对齐证据">这句还没处理完，或不是课堂文字记录。</Empty>
      : <div className="mcard">
        <div className="mreadmeta"><span className={'pill ' + result.status}>{labels[result.status]}</span>{result.reranked && <span className="tag reranked">语义重排确认</span>}</div>
        <h3 className="msecsmall">对齐结论</h3><p className="mreason">{result.reason || '—'}</p>
        {result.candidates?.length > 1 && <div className="mcandlist" role="group" aria-label="候选原文">
          {result.candidates.map((c, i) => <button key={i} className={'mcand ' + (i === cand ? 'active' : '')} onClick={() => setCand(i)}><span>候选 {i + 1} · p.{c.page}</span><small>{trimQuote(c.quote, 70)}</small></button>)}
        </div>}
        {hit?.score_breakdown && <details className="madvanced"><summary>评分明细</summary>
          {Object.entries({ S_fused: '语义匹配', S_context: '上下文', S_chapter: '章节', S_graph: '关联', S_history: '历史' }).map(([k, l]) => {
            const v = Number(hit.score_breakdown?.[k] ?? 0)
            return <div className="bar" key={k}><span>{l}</span><div className="track"><i style={{ width: Math.max(0, Math.min(100, v * 100)) + '%' }} /></div><small>{Math.round(v * 100)}%</small></div>
          })}
          <small className="muted">模式：{result.mode || '—'}　来源：{result.sources?.join('、') || '—'}</small>
        </details>}
        {result.confusable_concepts?.length ? <div className="confusable">易混：{result.confusable_concepts.map((c) => <span className="pill" key={c}>{c}</span>)}</div> : null}
        <h3 className="msecsmall">三路对照</h3>
        <p className="mhint">看看同一句话在普通直译、静态检索与知锚完整流程下有什么不同。</p>
        <button className="mghostbtn" disabled={cmpBusy} onClick={() => void openCompare()}><RefreshCw className={cmpBusy ? 'mspin' : ''} />{cmpBusy ? '正在生成对照…' : compare ? '重新生成对照' : '生成三路对照'}</button>
        {cmpError && <p className="merrtext" role="alert">{cmpError}</p>}
        {compare && <div className="mcompare">
          <div className="cmpcol"><span>普通直译</span><p>{compare.naive_translate?.translation || '—'}</p></div>
          <div className="cmpcol"><span>静态检索</span><p>{compare.static_rag?.top1 ? 'p.' + compare.static_rag.top1.page + '「' + trimQuote(compare.static_rag.top1.quote, 80) + '」' : '未找到候选'}</p></div>
          <div className="cmpcol full"><span>知锚完整流程</span><p>{compare.knowanchor_full?.reason || '—'}</p><small>{compare.cached ? '缓存结果' : '实时生成'}</small></div>
        </div>}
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
  const [version, setVersion] = useState('')
  const [busy, setBusy] = useState('')
  const [deviceOpen, setDeviceOpen] = useState(props.conn !== 'online')
  useEffect(() => { void CapApp.getInfo().then((i) => setVersion(i.version + ' (' + i.build + ')')).catch(() => setVersion(native ? '—' : '网页版')) }, [])
  useEffect(() => { if (props.conn !== 'online') setDeviceOpen(true) }, [props.conn])
  async function refreshQueues() {
    try { setQueue(await listDrafts() as Draft[]); setLivePending(await pendingCount()); setLiveFailed(await listFailedLive()) } catch { /* ignore */ }
  }
  useEffect(() => { void refreshQueues() }, [props.cid])
  function save(): string {
    const p = serverProblem(server); if (p) { setTest(p); return '' }
    setServerBase(server); setServer(server.trim()); setTest('已保存，正在检测连接…')
    return server.trim()
  }
  async function testConn() {
    const p = serverProblem(server); if (p) { setTest(p); return }
    if (!save()) return
    setBusy('test')
    try {
      const r = await props.recheck?.()
      if (!r) { setTest('当前版本不支持自动检测'); return }
      setTest(r.ok ? '连接正常 · ' + (r.mode || '后端已就绪') : '暂未连上：' + (r.error || '请检查地址、同一 Wi-Fi 与电脑防火墙'))
    } finally { setBusy('') }
  }
  async function saveOnly() {
    const v = save(); if (!v) return
    setBusy('save')
    try {
      const r = await props.recheck?.()
      if (r?.ok) setTest('已保存 · 连接正常（' + (r.mode || '已就绪') + '）')
      else if (r) setTest('已保存，但暂时连不上：' + (r.error || '请检查地址与电脑服务'))
    } finally { setBusy('') }
  }
  async function runDiag() {
    const out: string[] = []
    out.push('已保存地址：' + (getServerBase() || '（未配置）'))
    try { const r = await fetch(apiUrl('/api/health')); const j = await r.json(); out.push((r.ok ? '✓' : '✗') + ' 后端 ' + (r.ok ? '可访问 · ' + (j.mode || '') : '返回异常 HTTP ' + r.status)) }
    catch (e) { out.push('✗ 后端不可访问（' + ((e as Error).name || '网络错误') + '）') }
    out.push(native ? '采集方式：原生连续录音' : '采集方式：浏览器录音')
    const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus') ? '支持 WebM/Opus' : '以当前浏览器实际支持为准'
    out.push('录音格式：' + mime)
    try { const rows = await listDrafts(); const live = await pendingCount(); out.push('✓ 本机存储可写 · 旧草稿 ' + rows.length + ' 条 · 实时待传 ' + live + ' 条') } catch { out.push('✗ 本机存储不可用') }
    try { const q = await navigator.permissions.query({ name: 'microphone' as PermissionName }); out.push('麦克风权限：' + q.state) } catch { out.push('麦克风权限：以系统授权为准') }
    setDiag(out)
  }
  async function retry() {
    setBusy('retry')
    try {
      await retryFailedLive(); await flushLive(); await flushOld(); await refreshQueues()
      const r = await props.recheck?.()
      props.toast(r?.ok ? '已尝试补传并恢复连接' : '离线内容已保留，联网后可再补传')
    } catch (e) { props.toast('补传失败：' + errText(e)) } finally { setBusy('') }
  }
  const total = queue.length + livePending + liveFailed.length
  const conn = props.paused ? '同步已暂停' : props.conn === 'online' ? '当前连接正常' : props.conn === 'checking' ? '正在检测连接…' : props.conn === 'unconfigured' ? '还没有设置电脑端地址' : '当前无法连接电脑端'
  return <div className="mtab">
    <header className="mpagehead">
      <div className="mpageheadtext"><small><UserRound />我的学习空间</small><h1>我的</h1><p>连接设备，管理离线内容与学习记录</p></div>
    </header>
    <section className="mprofile">
      <div className="mavatar" aria-hidden="true"><UserRound /></div>
      <div className="mprofiletext"><small>知锚学习者</small><b>让每一次听懂，都有迹可循</b></div>
      <span className={'mprofilebadge ' + (props.online ? 'on' : '')}><i />{props.online ? '在线' : '离线'}</span>
    </section>
    <section className={'mcard mconn ' + (props.online ? 'ok' : '')}>
      <div className="mconnrow"><span className={'mconndot ' + (props.online ? 'ok' : '')} /><div><b>{conn}</b>{props.conn === 'offline' && <small>离线也能继续录音与输入，内容先保存在本机；恢复后自动补传。</small>}</div></div>
    </section>
    <section className="mcard mdevice">
      <button type="button" className="mdevicesummary" aria-expanded={deviceOpen} onClick={() => setDeviceOpen((v) => !v)}>
        <span className="mh3ico blue"><Wifi /></span>
        <span className="mdevicetext"><b>设备管理</b><small>{server || (native ? '尚未设置电脑端地址' : '当前网页所在地址')}</small></span>
        <ChevronDown className={deviceOpen ? 'rot' : ''} />
      </button>
      {deviceOpen && <div className="mdevicebody">
        <p className="mhint">手机与电脑连接同一个 Wi-Fi 后，填写电脑的局域网地址与端口。</p>
        <input className="mserver" value={server} placeholder="例如 http://10.236.14.177:8765" aria-label="服务器地址" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => { setServer(e.target.value); setTest('') }} />
        <div className="mbtnrow"><button className="mprimary" disabled={!!busy} onClick={() => void saveOnly()}>{busy === 'save' ? '保存中…' : '保存'}</button><button className="mghostbtn" disabled={!!busy} onClick={() => void testConn()}>{busy === 'test' ? '检测中…' : '测试连接'}</button></div>
        {testMsg && <p className={'mtestmsg ' + (testMsg.includes('正常') ? 'ok' : testMsg.includes('暂未') || testMsg.includes('连不上') || testMsg.includes('地址') ? 'bad' : '')} role="status">{testMsg}</p>}
        {native && props.conn === 'unconfigured' && <p className="mhint">首次使用请先填写地址并保存；若手机系统询问本地网络权限，请允许。</p>}
      </div>}
    </section>
    <section className="mcard">
      <h3><span className="mh3ico amber"><CloudOff /></span>离线内容 <span className="msofttag">{total} 条</span></h3>
      <p className="mhint">{total ? '以下内容还在本机，尚未全部送达。' : '没有待传内容，当前内容都已同步。'}</p>
      {total > 0 && <div className="mqueuelist">
        {queue.map((d) => <div className="mqueue" key={d.id}><span>{d.kind === 'photo' ? '板书照片' : d.kind === 'audio' ? '课堂录音' : d.text.slice(0, 22)}</span><small>{new Date(d.time).toLocaleTimeString('zh-CN', { hour12: false })}</small><button className="miconbtn" aria-label="删除这条待传内容" onClick={() => void discardOld(d.id).then(refreshQueues)}><Trash2 /></button></div>)}
        {liveFailed.map((d) => <div className="mqueue" key={d.id}><span>{d.kind === 'chunk' ? '音频分块' : '手动文本'} · {d.error || '发送失败'}</span><small>需处理</small><button className="miconbtn" aria-label="删除这条失败内容" onClick={() => void discardLive(d.id).then(refreshQueues)}><Trash2 /></button></div>)}
        {livePending > 0 && <div className="mqueue"><span>实时分块待传</span><small>{livePending} 条</small></div>}
      </div>}
      {total > 0 && <button className="mghostbtn" disabled={!!busy} onClick={() => void retry()}><RefreshCw className={busy === 'retry' ? 'mspin' : ''} />{busy === 'retry' ? '正在补传…' : '立即补传'}</button>}
    </section>
    <section className="mcard">
      <h3><span className="mh3ico violet"><Activity /></span>高级诊断</h3>
      <details className="madvanced"><summary>查看技术信息</summary>
        <button className="mghostbtn" onClick={() => void runDiag()}><Activity />开始诊断</button>
        {diag.map((line, i) => <p key={i} className={line.startsWith('✓') ? 'okline' : line.startsWith('✗') ? 'badline' : 'muted'}>{line}</p>)}
      </details>
    </section>
    <section className="mcard mabout"><h3><span className="mh3ico mint"><ShieldCheck /></span>关于</h3><p>知锚 KnowAnchor · 版本 {version || '—'}</p><p className="mhint">课堂听记先保留原话，再对照教材原文与证据。无法核实的内容会明确标为“待确认”或“暂无对应”，不会当作已确认知识。</p></section>
  </div>
}
