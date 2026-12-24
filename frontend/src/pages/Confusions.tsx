import { useEffect, useState } from 'react'
import { Plus, Check, BookOpen, Square, AlertTriangle, RefreshCw } from 'lucide-react'
import {
  type Props, getSessions, type SessionRow, createSession, endSession,
  getConfusions, type ConfusionRow, patchConfusion,
} from '../lib/api'
import { Empty } from '../components/UI'

export function Confusions({ cid, name, open, toast }: Props & { open: (id: number, page?: number) => void }) {
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [list, setList] = useState<ConfusionRow[]>([])
  const [active, setActive] = useState<number | 'all'>('all')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)

  async function load() {
    try {
      const [s, c] = await Promise.all([getSessions(cid), getConfusions(cid)])
      setSessions(s.sessions); setList(c.confusions); setError('')
    } catch (e) {
      setError((e as Error)?.message || '加载失败')
    } finally { setLoading(false) }
  }
  useEffect(() => { setLoading(true); setActive('all'); void load() }, [cid, attempt])

  const visible = active === 'all' ? list : list.filter((row) => row.session_id === active)
  const current = sessions.find((s) => s.status === 'active')

  async function newSession() {
    setBusy(true)
    try { await createSession(cid, '课次 ' + new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })); await load(); toast('已新建课次') }
    catch (e) { toast(String(e)) } finally { setBusy(false) }
  }
  async function stopCurrent() {
    if (!current) return
    setBusy(true)
    try { await endSession(current.id); await load(); toast('已结束课次') }
    catch (e) { toast(String(e)) } finally { setBusy(false) }
  }
  async function toggle(row: ConfusionRow, mastered: boolean) {
    setBusy(true)
    try { await patchConfusion(row.id, { mastered }); await load(); toast(mastered ? '已标记为掌握' : '已恢复为待掌握') } catch (e) { toast('保存失败：' + String(e)) } finally { setBusy(false) }
  }
  async function note(row: ConfusionRow, value: string) {
    setBusy(true)
    try { await patchConfusion(row.id, { note: value }); await load(); toast('已保存笔记') } catch (e) { toast('保存失败：' + String(e)) } finally { setBusy(false) }
  }
  function snapshot(row: ConfusionRow): { text?: string; question?: string; status?: string; candidates?: { page?: number; quote?: string }[] } {
    try { return JSON.parse(row.context_snapshot_json || '{}') } catch { return {} }
  }

  return (
    <main className="page">
      <small>CONFUSION INBOX　/　{name}</small>
      <div className="line"><h1>疑问诊所</h1>
        <button className="end" disabled={busy} onClick={newSession}><Plus />新建课次</button>
        {current && <button className="end" disabled={busy} onClick={stopCurrent}><Square />结束当前课次</button>}
      </div>
      {error && <div className="merror" role="alert"><AlertTriangle /><span>疑问记录加载失败：{error}</span><button onClick={() => { setLoading(true); retry(attempt + 1) }}><RefreshCw />重试</button></div>}
      <div className="sessionbar">
        <button className={'chip ' + (active === 'all' ? 'active' : '')} onClick={() => setActive('all')}>全部</button>
        {sessions.map((s) => <button key={s.id} className={'chip ' + (active === s.id ? 'active' : '')} onClick={() => setActive(s.id)}>{s.title}{s.status === 'active' ? ' · 进行中' : ''}</button>)}
      </div>
      {loading ? <p className="muted">正在加载疑问记录…</p> : !visible.length ? <Empty title="暂无疑问记录">{error ? '加载失败后请重试。' : '点击工作台「没听懂」按钮，会自动生成疑问快照。'}</Empty> : visible.map((row) => {
        const snap = snapshot(row)
        const page = snap.candidates?.[0]?.page
        return <section className="confusion" key={row.id}>
          <div className="line">
            <small>{row.created_at}</small>
            {row.resolved_by_backfill === 1 && <span className="badge resolved">课上已随下文自动解答</span>}
            <span className="end" />
            <button disabled={busy} className={'chip ' + (row.mastered ? 'active' : '')} onClick={() => toggle(row, !row.mastered)}><Check />{row.mastered ? '已掌握' : '标记已掌握'}</button>
          </div>
          <p className="conftext">{snap.text || (snap.question && !snap.question.startsWith('没听懂') ? snap.question : '（未关联到具体课堂原话）')}</p>
          {snap.candidates?.[0]?.quote && <>
            <small className="muted">当时的{snap.status === 'confirmed' ? '已确认教材原文' : '待核实候选'} · 仅供复盘对照</small>
            <blockquote>{snap.candidates[0].quote}</blockquote>
          </>}
          <div className="line">
            <input key={row.id + ':' + (row.note || '')} defaultValue={row.note} placeholder="个人反思笔记…" onBlur={(e) => { if (e.target.value !== row.note) void note(row, e.target.value) }} />
            <button className="end" onClick={() => open(cid, page || 1)}><BookOpen />在工作台回顾{page ? ' · p.' + page : ''}</button>
          </div>
        </section>
      })}
    </main>
  )
}
