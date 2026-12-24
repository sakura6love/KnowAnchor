import { useEffect, useRef, useState } from 'react'
import {
  Settings as SettingsIcon, Camera as CameraIcon, Mic, Square, Bookmark, FileAudio, Keyboard,
  Plus, FileText, AlertTriangle, RefreshCw, Trash2, Download, Activity, CheckCircle2, XCircle,
  ChevronRight, UploadCloud, List, Wifi, WifiOff,
} from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import { App as CapApp } from '@capacitor/app'
import {
  api, type Props, type Course, type DocumentRow, type Job, type SessionRow,
  type GraphPayload, uploadDocument, getJob, getDocuments, getSessions,
  createSession, endSession, getGraph, compareSentence, type CompareResult,
  labels, concept, clock,
} from '../lib/api'
import { getServerBase, setServerBase, apiUrl, serverProblem } from '../lib/platform'
import { list as listDrafts, flush, discard, type Draft } from '../lib/offlineQueue'
import { Empty, Waiting } from '../components/UI'

const VERSION_NOTE = '当前版本为 WebView/Capacitor 混合原生应用（支持真机采集、离线缓存与远程精校）；端侧离线 ASR 插件将在后续版本接入'
type Tab = 'class' | 'docs' | 'read' | 'settings'
const TABS: [Tab, string][] = [['class', '课堂'], ['docs', '资料'], ['read', '精读'], ['settings', '设置']]
type Shot = { url: string; status: string }

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  for (const mime of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported(mime)) return mime
  }
  return ''
}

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

function ClassTab(props: Props & { shots: Shot[]; onShot?: () => void; onSettings: () => void; onOpenRead: (id: string) => void }) {
  const { state, queue, online, paused, pause, send, sendAudio, name, shots, onShot } = props
  const [started, start] = useState(0)
  const [seconds, tick] = useState(0)
  const [level, meter] = useState(0)
  const [error, warn] = useState('')
  const [manual, edit] = useState('')
  const rec = useRef<MediaRecorder | null>(null)
  useEffect(() => () => { if (rec.current?.state === 'recording') rec.current.stop() }, [])
  async function record() {
    if (started) { rec.current?.stop(); start(0); return }
    if (!navigator.mediaDevices?.getUserMedia) { warn('不支持录音(getUserMedia 不可用)，请用「导入音频」'); return }
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = pickMime()
      const device = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      const ctx = new AudioContext(); const an = ctx.createAnalyser(); const buf = new Uint8Array(an.fftSize)
      ctx.createMediaStreamSource(stream).connect(an)
      const chunks: Blob[] = []; const time = Date.now(); rec.current = device
      const timer = setInterval(() => { an.getByteTimeDomainData(buf); meter(Math.min(1, Math.max(...buf.map((v) => Math.abs(v - 128))) / 64)); tick(Math.floor((Date.now() - time) / 1000)) }, 120)
      device.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      device.onstop = () => {
        clearInterval(timer); void ctx.close(); meter(0); start(0); stream?.getTracks().forEach((t) => t.stop())
        const blob = new Blob(chunks, { type: device.mimeType || mime || 'audio/webm' })
        if (blob.size === 0) { warn('录音为空(blob.size=0)：可能权限被拒或格式不支持，请导入音频'); return }
        void sendAudio(blob).catch((e: Error) => warn('上传失败：' + e.message))
      }
      device.start(1000); start(time); tick(0); warn('')
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop())
      const e = err as Error
      warn(e.name === 'NotAllowedError' ? '麦克风权限被拒，请在系统设置允许录音' : '录音失败：' + e.name + ': ' + e.message)
    }
  }
  const feed = [...state.events, ...queue.filter((q) => !state.events.some((e) => e.id === q.id))].sort((a, b) => b.time - a.time).slice(0, 12)
  return <div className="mtab">
    <header className="mtabhead"><b>{name}</b>
      <span className="end" />
      <button className={'chip ' + (online ? 'active' : '')} onClick={() => pause(!paused)}>{online ? <Wifi /> : <WifiOff />}{online ? '在线' : '离线'}</button>
    </header>
    <div className="recstage">
      <output>{new Date(seconds * 1000).toISOString().slice(11, 19)}</output>
      <div className="volume">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ height: 4 + level * 34 * (1 - Math.abs(i - 14) / 16), background: level > i / 28 ? '#0F6B60' : undefined }} />)}</div>
      {error && <small className="caperr">{error}</small>}
    </div>
    <div className="recbar">
      <button onClick={() => void send('question', '没听懂 · 待回顾').catch((e: Error) => warn(e.message))}><Bookmark />没听懂</button>
      <button className={started ? 'stop' : 'primary'} onClick={record}>{started ? <Square /> : <Mic />}{started ? '结束' : '开始录制'}</button>
      {onShot ? <button onClick={onShot}><CameraIcon />拍板书</button> : null}
      <label className="chip"><FileAudio />导入音频<input hidden type="file" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) void sendAudio(f).catch((err: Error) => warn('音频上传失败：' + err.message)); e.target.value = '' }} /></label>
    </div>
    <div className="manualrow"><Keyboard /><input value={manual} placeholder="手动输入课堂原话…" onChange={(e) => edit(e.target.value)} /><button disabled={!manual.trim()} onClick={() => { void send('text', manual.trim()).then(() => edit('')).catch((e: Error) => warn(e.message)) }}>提交</button></div>
    {shots.length > 0 && <div className="mgallery">{shots.map((s, i) => <figure key={i}><img src={s.url} alt="板书" /><figcaption className={s.status === '失败' ? 'bad' : ''}>{s.status}</figcaption></figure>)}</div>}
    <h3 className="msec">本节动态</h3>
    <div className="mfeed">{feed.map((row) => {
      const st = row.kind === 'question' ? 'mark' : (row.result?.status || 'unmatched')
      return <button className="mfeedrow" key={row.id} onClick={() => props.onOpenRead(row.id)}>
        <i className={'dot ' + (st === 'mark' ? 'mark' : st)} />
        <div><b>{clock(row.time)}</b><span>{row.text || (row.kind === 'photo' ? '板书照片' : '课堂录音')}</span>{row.result && <small>{labels[row.result.status]} · {row.result.reason}</small>}</div>
        <ChevronRight />
      </button>
    })}{!feed.length && <Empty title="还没有课堂记录">点击下方开始录制，或导入音频/手动输入。</Empty>}</div>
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
  const [compare, setCompare] = useState<CompareResult | null>(null)
  async function openCompare() {
    if (!row) return
    try { setCompare(await compareSentence(cid, { utterance_id: row.id, text: row.text })) } catch (e) { toast(String(e)) }
  }
  return <div className="mtab">
    <div className="subtabs">{[['timeline', '时间轴'], ['text', '教材原文'], ['evidence', '证据与对照']].map(([k, l]) => <button key={k} className={sub === k ? 'active' : ''} onClick={() => setSub(k as typeof sub)}>{l}</button>)}</div>
    {sub === 'timeline' && <div className="mfeed">{state.events.length ? [...state.events].reverse().map((e) => <button className={'mfeedrow ' + (e.id === selected ? 'active' : '')} key={e.id} onClick={() => { setSelected(e.id); setSub('text') }}><i className={'dot ' + (e.result?.status || 'unmatched')} /><div><b>{clock(e.time)}</b><span>{e.text}</span>{e.result && <small>{labels[e.result.status]}</small>}</div></button>) : <Empty title="暂无课堂记录" />}</div>}
    {sub === 'text' && (!hit ? <Empty title="暂无教材原文">该句暂无对齐候选。</Empty> : <div className="mcard"><small>{row?.text}</small><blockquote className="quote">{hit.quote}</blockquote><p>p.{hit.page} · {hit.chapter}</p><button className="chip" onClick={() => setSub('evidence')}>查看证据 <ChevronRight /></button></div>)}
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
  const [diag, setDiag] = useState<string[]>([])
  const [version, setVersion] = useState('—')
  useEffect(() => { void CapApp.getInfo().then((i) => setVersion(i.version + ' (' + i.build + ')')).catch(() => {}) }, [])
  useEffect(() => { void listDrafts().then((rows) => setQueue(rows as Draft[])).catch(() => {}) }, [])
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
    const mimes = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].filter((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m))
    out.push((mimes.length ? '✓' : '✗') + ' 支持录音格式：' + (mimes.join(', ') || '无'))
    try { const rows = await listDrafts(); out.push('✓ IndexedDB 可用 · 待传 ' + rows.length + ' 条') } catch { out.push('✗ IndexedDB 不可用') }
    try { const q = await navigator.permissions.query({ name: 'microphone' as PermissionName }); out.push('麦克风权限状态：' + q.state) } catch { out.push('麦克风权限状态：未知（需真机）') }
    setDiag(out)
  }
  async function retry() { try { await flush(); setQueue((await listDrafts()) as Draft[]); props.toast('已尝试补传') } catch (e) { props.toast(String(e)) } }
  return <div className="mtab">
    <h2 className="mtitle">设置与诊断</h2>
    <section className="mcard"><h3>服务器地址</h3>
      <input value={server} placeholder="http://10.236.14.177:8765" onChange={(e) => setServer(e.target.value)} />
      <div className="line"><button className="chip" onClick={save}>保存</button><button className="chip" onClick={testConn}>测试连接</button></div>
      {testMsg && <p className="muted">{testMsg}</p>}
    </section>
    <section className="mcard"><h3>离线队列 · {queue.length}</h3>
      <button className="chip" onClick={retry}><RefreshCw />立即补传</button>
      {queue.map((d) => <div className="mqueue" key={d.id}><b>{d.kind}</b><span>{d.text.slice(0, 16)}</span><small>{new Date(d.time).toLocaleTimeString('zh-CN')}</small><button onClick={() => void discard(d.id).then(async () => setQueue((await listDrafts()) as Draft[]))}><Trash2 /></button></div>)}
      {!queue.length && <small className="muted">暂无待传草稿</small>}
    </section>
    <section className="mcard"><h3>真机自检</h3>
      <button className="chip" onClick={runDiag}><Activity />开始诊断</button>
      {diag.map((line, i) => <p key={i} className={line.startsWith('✓') ? 'okline' : line.startsWith('✗') ? 'badline' : 'muted'}>{line}</p>)}
    </section>
    <section className="mcard"><h3>应用更新</h3><p className="muted">当前版本 {version}</p><p className="muted">{VERSION_NOTE}</p></section>
  </div>
}
void CheckCircle2; void XCircle; void List; void concept
