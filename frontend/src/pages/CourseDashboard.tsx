import { useEffect, useState } from 'react'
import {
  UploadCloud,
  Smartphone,
  ArrowRight,
  ShieldCheck,
  Copy,
  Plus,
  BookOpen,
} from 'lucide-react'
import {
  type Props,
  type Course,
  type State,
  type Memory as Alias,
  api,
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
export function CourseDashboard({
  courses,
  open,
  toast,
  refresh,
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
  const [data, set] = useState<Record<
      string,
      { total: number; accuracy: number; hit1: number | null }
    > | null>(),
    [error, warn] = useState(false)
  function load() {
    warn(false)
    api('benchmark')
      .then(set)
      .catch(() => warn(true))
  }
  useEffect(load, [])
  const command =
    '.\\.venv\\Scripts\\python.exe -m backend.app.evaluation.benchmark data/datasets/dev.json'
  return (
    <main className="page">
      <small>BENCHMARK　/　最近一次本机评测</small>
      <h1>评测报告</h1>
      <section className="card">
        {error ? (
          <button onClick={load}>加载失败，重试</button>
        ) : data === undefined ? (
          <Waiting />
        ) : !data ? (
          <Empty title="尚未生成评测报告">请在项目根目录运行下方命令</Empty>
        ) : (
          Object.entries(data).map(([method, row]) => (
            <div key={method}>
              <h3>
                {method} · {row.total} 条
              </h3>
              {Object.entries({
                状态准确率: row.accuracy,
                '页码 Hit@1': row.hit1,
              }).map(([label, value]) => (
                <div key={label} className="score report">
                  {label}
                  <meter value={value ?? 0} />
                  {value == null ? '—' : (value * 100).toFixed(1) + '%'}
                </div>
              ))}
            </div>
          ))
        )}
      </section>
      <p>结果仅代表对应样本，示例数据不能用于泛化结论。</p>
      <code>{command}</code>
      <button
        onClick={() =>
          navigator.clipboard
            .writeText(command)
            .then(() => toast('命令已复制'))
            .catch(() => toast('请手动复制命令'))
        }
      >
        <Copy />
        复制命令
      </button>
    </main>
  )
}
