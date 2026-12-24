import { useEffect, useState } from 'react'
import {
  UploadCloud,
  Smartphone,
  ArrowRight,
  ShieldCheck,
  Copy,
  Plus,
  BookOpen,
  FileText,
  AlertTriangle,
} from 'lucide-react'
import {
  type Props,
  type Course,
  type State,
  type Memory as Alias,
  type DocumentRow,
  type Job,
  type Evaluation,
  api,
  uploadDocument,
  getJob,
  getDocuments,
  getEvaluation,
} from '../lib/api'
import { Waiting, Empty, MemoryForm } from '../components/UI'
import { loadBook } from '../components/Reader'

function Card({
  course,
  open,
}: {
  course: Course
  open: (id: number, page: number) => void
}) {
  const [info, set] = useState(''),
    [vector, show] = useState('')
  useEffect(() => {
    const task = loadBook(course.id)
    let closed = false
    Promise.all([task.promise, api(course.id + '/state')])
      .then(([doc, state]: [any, State]) => {
        if (closed) return
        set(
          doc.numPages +
            ' 页　 ·　' +
            state.chapters.length +
            ' 章节　 ·　' +
            state.events.length +
            ' 条记录',
        )
        show(
          state.events.some((row) =>
            row.result?.candidates.some(
              (hit) => hit.score_breakdown?.S_semantic != null,
            ),
          )
            ? '记录含向量评分'
            : '向量缓存未核实',
        )
      })
      .catch(() => {
        if (!closed) set('教材信息暂不可用')
      })
    return () => {
      closed = true
      void task.destroy()
    }
  }, [course.id])
  return (
    <section className="card">
      <div className="line">
        <BookOpen />
        <small>PDF　/　{vector}</small>
      </div>
      <h2>{course.name}</h2>
      {info ? <p>{info}</p> : <Waiting />}
      <div className="actions">
        <button className="primary" onClick={() => open(course.id, 1)}>
          进入工作台
          <ArrowRight />
        </button>
        <button onClick={() => open(course.id, 2)}>
          <Smartphone />
          采集
        </button>
      </div>
    </section>
  )
}
const ROLE_LABEL: Record<string, string> = { textbook: '英文教材', slides: '课程课件', handout: '讲义作业', glossary: '术语表' }
const STAGE_LABEL: Record<string, string> = { queued: '排队', parsing: '解析', embedding: '向量化', graph: '构图', done: '就绪', failed: '失败' }

function DocumentsSection({ cid, toast }: { cid: number; toast: (m: string) => void }) {
  const [role, setRole] = useState('textbook')
  const [list, setList] = useState<DocumentRow[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(false)
  async function reload() {
    try { const data = await getDocuments(cid); setList(data.documents) } catch { /* ignore */ }
  }
  useEffect(() => { void reload() }, [cid])
  async function upload(file?: File) {
    if (!file) return
    const ok = ['.pdf', '.pptx', '.docx', '.md', '.txt', '.csv'].some((ext) => file.name.toLowerCase().endsWith(ext))
    if (!ok) { toast('支持 .pdf/.pptx/.docx/.md/.txt/.csv；旧 .ppt/.doc 请另存为新格式'); return }
    setBusy(true); setJob(null)
    try {
      const resp = await uploadDocument(cid, file, role) as { job_id?: number; status?: string }
      if (resp.status === 'exists') { toast('相同文件已存在，已跳过重复解析/向量化'); await reload(); return }
      let cur: Job | null = null
      for (let i = 0; i < 150; i += 1) {
        cur = await getJob(resp.job_id as number)
        setJob(cur)
        if (cur.status === 'success' || cur.status === 'failed') break
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
      if (cur?.status === 'success') { toast('资料解析完成 · 已纳入检索'); await reload() }
      else toast('解析失败：' + (cur?.error || '未知'))
    } catch (error) { toast(String(error)) } finally { setBusy(false) }
  }
  return (
    <section className="docs">
      <div className="line"><b>资料关联 · 当前课程</b><span className="end" /><small>{busy ? '处理中…' : '支持 PDF / PPTX / DOCX / MD / TXT / CSV'}</small></div>
      <div className="roleseg">{Object.entries(ROLE_LABEL).map(([key, label]) => (
        <button key={key} className={role === key ? 'active' : ''} onClick={() => setRole(key)}>{label}</button>))}</div>
      <label className={'drop small ' + (drag ? 'active' : '')}
        onDragOver={(event) => { event.preventDefault(); setDrag(true) }}
        onDragLeave={() => setDrag(false)}
        onDrop={(event) => { event.preventDefault(); setDrag(false); void upload(event.dataTransfer.files[0]) }}>
        <UploadCloud />
        <b>拖入资料，或点击选择文件</b>
        <small>旧 .ppt / .doc 请另存为 .pptx / .docx；单文件 ≤ 50MB</small>
        <input type="file" hidden accept=".pdf,.pptx,.docx,.md,.txt,.csv" onChange={(event) => void upload(event.target.files?.[0])} />
      </label>
      {job && (
        <div className="jobbar">
          <span>{STAGE_LABEL[job.stage] || job.stage}</span>
          <div className="track"><i style={{ width: job.progress_pct + '%' }} /></div>
          <small>{job.progress_pct}%</small>
        </div>
      )}
      <div className="doclist">
        {list.map((doc) => (
          <div className="docrow" key={doc.id}>
            <FileText />
            <b>{doc.filename}</b>
            <span className="tag">{doc.file_type}</span>
            <span className="tag role">{ROLE_LABEL[doc.doc_role] || doc.doc_role}</span>
            <small>{doc.page_count} 页</small>
            {doc.is_scanned ? <AlertTriangle className="warnicon" /> : null}
            <span className={'pill ' + (doc.status === 'ready' ? 'confirmed' : 'pending')}>{doc.status}</span>
          </div>
        ))}
        {!list.length && <small className="muted">暂无关联资料，请上传 PDF/PPTX/DOCX/MD/TXT/CSV。</small>}
      </div>
    </section>
  )
}

export function CourseDashboard({
  courses,
  open,
  toast,
  refresh,
  cid,
}: Props & { courses: Course[]; open: (id: number, page: number) => void }) {
  const [file, set] = useState<File>(),
    [name, title] = useState(''),
    [busy, wait] = useState(false),
    [drag, hover] = useState(false)
  function choose(file?: File) {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.pdf') || file.size > 30000000) {
      toast('请选择 30 MB 以内的 PDF')
      return
    }
    set(file)
    title(file.name.slice(0, -4).slice(0, 60))
  }
  return (
    <main className="page">
      <small>LIBRARY　/　{courses.length}</small>
      <h1>课程大厅</h1>
      <label
        className={'drop ' + (drag ? 'active' : '')}
        onDragOver={(event) => {
          event.preventDefault()
          hover(true)
        }}
        onDragLeave={() => hover(false)}
        onDrop={(event) => {
          event.preventDefault()
          hover(false)
          choose(event.dataTransfer.files[0])
        }}
      >
        <UploadCloud />
        <b>{file?.name || '拖入教材，或点击选择文件'}</b>
        <small>文字版 PDF · 最大 30 MB</small>
        <input
          type="file"
          hidden
          accept=".pdf"
          onChange={(event) => choose(event.target.files?.[0])}
        />
      </label>
      {busy ? (
        <Waiting title="正在上传并解析教材" />
      ) : (
        file && (
          <form
            className="line"
            onSubmit={async (event) => {
              event.preventDefault()
              wait(true)
              const data = new FormData()
              data.set('name', name)
              data.set('file', file)
              try {
                const id = await api('courses', data)
                set(undefined)
                await refresh()
                toast('教材解析完成 · 课程 ' + id)
              } catch (error) {
                toast(String(error))
              } finally {
                wait(false)
              }
            }}
          >
            <input
              required
              aria-label="课程名称"
              value={name}
              maxLength={60}
              onChange={(event) => title(event.target.value)}
            />
            <button className="primary">导入课程</button>
          </form>
        )
      )}
      <DocumentsSection cid={cid} toast={toast} />
      <div className="cards">
        {courses.map((course) => (
          <Card key={course.id} course={course} open={open} />
        ))}
      </div>
      <aside>
        <ShieldCheck />{' '}
        课程与文件保存在本机。启用远程模型后，教材片段、原话或录音会发送至配置的服务。请仅导入获授权的匿名材料。
      </aside>
    </main>
  )
}
export function Memory(props: Props) {
  const [adding, form] = useState(false),
    [busy, set] = useState(0)
  const aliases = props.state.aliases
  async function change(alias: Alias) {
    set(alias.id)
    try {
      if (alias.active)
        await api(props.cid + '/aliases/' + alias.id, undefined, 'DELETE')
      else
        await api(props.cid + '/aliases', {
          term: alias.term,
          phrase: alias.phrase,
          chapter: alias.chapter,
          context_hint: alias.context_hint || '',
        })
      await props.refresh()
      props.toast(alias.active ? '已撤销' : '已重新添加，命中次数重新统计')
    } catch (error) {
      props.toast(String(error))
    } finally {
      set(0)
    }
  }
  return (
    <main className="page">
      <small>{props.name}</small>
      <div className="line">
        <h1>习惯记忆</h1>
        <button className="primary end" onClick={() => form(true)}>
          <Plus />
          添加记忆
        </button>
      </div>
      <section className="card">
        {!aliases.length ? (
          <Empty title="还没有记忆">
            在工作台修正课堂表达，或在这里手动添加。
          </Empty>
        ) : (
          aliases.map((alias) => (
            <div className="memory" key={alias.id}>
              <b>{alias.phrase}</b>
              <span>{alias.term}</span>
              <small>
                {alias.chapter || '本课程'} ·{' '}
                {alias.context_hint || '无上下文限制'}
              </small>
              <small>{alias.hit_count} 次</small>
              <span className={'pill ' + (alias.active ? 'confirmed' : '')}>
                {alias.active ? '启用' : '已撤销'}
              </span>
              <button
                disabled={
                  !!busy ||
                  (!alias.active &&
                    aliases.some(
                      (other) =>
                        other.active &&
                        other.chapter === alias.chapter &&
                        other.phrase === alias.phrase &&
                        other.term === alias.term &&
                        other.context_hint === alias.context_hint,
                    ))
                }
                onClick={() => change(alias)}
              >
                {busy === alias.id ? '处理中' : alias.active ? '撤销' : '恢复'}
              </button>
            </div>
          ))
        )}
      </section>
      {adding && <MemoryForm props={props} close={() => form(false)} />}
    </main>
  )
}
export function Report({ toast }: Props) {
  const [data, set] = useState<Evaluation | null>(null)
  const [error, warn] = useState(false)
  useEffect(() => { getEvaluation().then(set).catch(() => warn(true)) }, [])
  const command = '.\\.venv\\Scripts\\python.exe -m backend.app.evaluation.benchmark --split dev'
  const metrics: [string, string][] = [['hit_at_1', 'Hit@1'], ['hit_at_3', 'Hit@3'],
    ['disambiguation_rate', '消歧率'], ['abstention_rate', '拒答率'],
    ['false_link_rate', '错误关联率'], ['avg_latency_ms', '平均耗时']]
  function width(key: string, value: number | null) {
    const v = Number(value ?? 0)
    return Math.min(100, key === 'avg_latency_ms' ? v * 0.02 : v * 100) + '%'
  }
  function text(key: string, value: number | null) {
    if (value == null) return '—'
    return key === 'avg_latency_ms' ? Number(value).toFixed(0) + ' ms' : (Number(value) * 100).toFixed(1) + '%'
  }
  return (
    <main className="page">
      <small>BENCHMARK　/　消融看板</small>
      <h1>评测报告</h1>
      {error ? <button onClick={() => location.reload()}>加载失败，重试</button>
        : !data ? <Waiting />
        : !data.available ? (<>
            <section className="card"><Empty title="尚未生成评测报告">请在项目根目录运行下方命令后再刷新</Empty></section>
            <code>{command}</code>
            <button onClick={() => navigator.clipboard.writeText(command).then(() => toast('命令已复制')).catch(() => toast('请手动复制命令'))}><Copy />复制命令</button>
          </>)
        : (<section className="card report-bars">
            {Object.entries(data.variants || {}).map(([variant, row]) => (
              <div className={'variant ' + (variant === 'knowanchor_full' ? 'full' : '')} key={variant}>
                <h4>{variant}</h4>
                {metrics.map(([key, label]) => (
                  <div className="bar" key={key}>
                    <span>{label}</span>
                    <div className="track"><i style={{ width: width(key, row[key]) }} /></div>
                    <small>{text(key, row[key])}</small>
                  </div>
                ))}
              </div>
            ))}
            <footer>split：{data.split || '—'}　{data.note || ''}</footer>
          </section>)}
    </main>
  )
}
