import { useEffect, useState } from 'react'
import { Plus, Check, BookOpen, Square } from 'lucide-react'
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

  async function load() {
    const [s, c] = await Promise.all([getSessions(cid), getConfusions(cid)])
    setSessions(s.sessions); setList(c.confusions)
  }
  useEffect(() => { void load().catch(() => {}) }, [cid])

  const visible = active === 'all' ? list : list.filter((row) => row.session_id === active)
  const current = sessions.find((s) => s.status === 'active')

  async function newSession() {
    setBusy(true)
    try { await createSession(cid, '课次 ' + new Date().toLocaleDateString('zh-CN')); await load(); toast('已新建课次') }
    catch (e) { toast(String(e)) } finally { setBusy(false) }
  }
  async function stopCurrent() {
    if (!current) return
    setBusy(true)
    try { await endSession(current.id); await load(); toast('已结束课次') }
    catch (e) { toast(String(e)) } finally { setBusy(false) }
  }
  async function toggle(row: ConfusionRow, mastered: boolean) {
    try { await patchConfusion(row.id, { mastered }); await load() } catch (e) { toast(String(e)) }
  }
  async function note(row: ConfusionRow, value: string) {
    try { await patchConfusion(row.id, { note: value }); toast('已保存笔记') } catch (e) { toast(String(e)) }
  }
  function snapshot(row: ConfusionRow): { text?: string; candidates?: { page?: number; quote?: string }[] } {
    try { return JSON.parse(row.context_snapshot_json || '{}') } catch { return {} }
  }

  return (
    <main className="page">
      <small>CONFUSION INBOX　/　{name}</small>
      <div className="line"><h1>疑问诊所</h1>
        <button className="end" disabled={busy} onClick={newSession}><Plus />新建课次</button>
        {current && <button className="end" disabled={busy} onClick={stopCurrent}><Square />结束当前课次</button>}
      </div>
      <div className="sessionbar">
        <button className={'chip ' + (active === 'all' ? 'active' : '')} onClick={() => setActive('all')}>全部</button>
        {sessions.map((s) => <button key={s.id} className={'chip ' + (active === s.id ? 'active' : '')} onClick={() => setActive(s.id)}>{s.title}{s.status === 'active' ? ' · 进行中' : ''}</button>)}
      </div>
      {!visible.length ? <Empty title="暂无疑问记录">点击工作台「没听懂」按钮，会自动生成疑问快照。</Empty> : visible.map((row) => {
        const snap = snapshot(row)
        const page = snap.candidates?.[0]?.page
        return <section className="confusion" key={row.id}>
          <div className="line">
            <small>{row.created_at}</small>
            {row.resolved_by_backfill === 1 && <span className="badge resolved">课上已随下文自动解答</span>}
            <span className="end" />
            <button className={'chip ' + (row.mastered ? 'active' : '')} onClick={() => toggle(row, !row.mastered)}><Check />{row.mastered ? '已掌握' : '标记已掌握'}</button>
          </div>
          <p className="conftext">{snap.text || '（疑问快照）'}</p>
          {snap.candidates?.[0]?.quote && <blockquote>{snap.candidates[0].quote}</blockquote>}
          <div className="line">
            <input defaultValue={row.note} placeholder="个人反思笔记…" onBlur={(e) => { if (e.target.value !== row.note) void note(row, e.target.value) }} />
            <button className="end" onClick={() => open(cid, page || 1)}><BookOpen />在工作台回顾{page ? ' · p.' + page : ''}</button>
          </div>
        </section>
      })}
    </main>
  )
}
