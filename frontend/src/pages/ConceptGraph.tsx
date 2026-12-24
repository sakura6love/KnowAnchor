import { useEffect, useRef, useState } from 'react'
import { X, Crosshair, AlertTriangle, RefreshCw } from 'lucide-react'
import { type Props, getGraph, type GraphPayload, type GraphNode } from '../lib/api'
import { Empty } from '../components/UI'

const EDGE: Record<string, { stroke: string; dash: string; arrow: boolean }> = {
  prerequisite: { stroke: 'var(--accent)', dash: '', arrow: true },
  part_of: { stroke: '#5B6B8C', dash: '', arrow: true },
  related: { stroke: '#B7AFA2', dash: '6 5', arrow: false },
  contrast: { stroke: 'var(--warn)', dash: '2 4', arrow: false },
}
const EDGE_LABEL: Record<string, string> = { prerequisite: '前置', part_of: '包含', related: '相关', contrast: '易混对比' }

function nodeStatus(n: GraphNode) {
  if (n.confused_count > 0) return 'confused'
  if (n.confirmed_count > 0) return 'confirmed'
  return 'neutral'
}

export function ConceptGraph({ cid, open }: Props & { open: (id: number, page?: number) => void }) {
  const [graph, set] = useState<GraphPayload | null>(null)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [selected, pick] = useState<GraphNode | null>(null)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)

  useEffect(() => {
    set(null)
    setError('')
    pick(null)
    getGraph(cid).then((data) => { set(data); setError('') }).catch((e: Error) => {
      set({ nodes: [], edges: [], source: 'cooccurrence_fallback' })
      setError(e?.message || '概念脉络加载失败')
    })
  }, [cid, attempt])

  if (!graph) return <main className="page"><h1>概念脉络</h1><p>加载中…</p></main>
  if (error) {
    return <main className="page"><small>CONCEPT GRAPH</small><h1>概念脉络</h1>
      <div className="merror" role="alert"><AlertTriangle /><span>概念脉络加载失败：{error}</span><button onClick={() => retry(attempt + 1)}><RefreshCw />重试</button></div></main>
  }
  const nodes = graph.nodes
  if (!nodes.length) {
    return <main className="page"><small>CONCEPT GRAPH</small><h1>概念脉络</h1>
      <Empty title="暂无概念图谱">上传 PDF/PPTX/DOCX 并解析后，系统会基于共现与标题层级构建关系图。</Empty></main>
  }
  const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)))
  const pos = new Map<number, { x: number; y: number }>()
  nodes.forEach((n, i) => pos.set(n.id, { x: (i % cols) * 190 + 110, y: Math.floor(i / cols) * 118 + 80 }))
  const W = cols * 190 + 120, H = Math.ceil(nodes.length / cols) * 118 + 110
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const isFallback = graph.source !== 'llm_extracted'

  return (
    <div className="graphpage">
      <header className="graphhead">
        <div><small>CONCEPT GRAPH　/　{cid}</small><h1>概念脉络</h1></div>
        <span className="graphsource">{isFallback ? '共现统计 · 待核实' : '模型抽取'}</span>
      </header>
      {isFallback && <div className="graphwarn" role="note"><AlertTriangle />当前关系由术语共现与标题顺序自动生成，仅作复习线索；“前置/易混”不代表已经由教材或模型核实。</div>}
      <div className="graphcanvas"
        onWheel={(e) => { const k = Math.min(2.4, Math.max(0.5, view.k * (e.deltaY < 0 ? 1.1 : 0.9))); setView({ ...view, k }) }}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y } }}
        onPointerMove={(e) => { if (drag.current) setView((v) => ({ ...v, x: drag.current!.vx + e.clientX - drag.current!.x, y: drag.current!.vy + e.clientY - drag.current!.y })) }}
        onPointerUp={() => { drag.current = null }}
        onPointerLeave={() => { drag.current = null }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%">
          <defs>
            <marker id="arrow-accent" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L7,3 L0,6" fill="var(--accent)" /></marker>
            <marker id="arrow-slate" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L7,3 L0,6" fill="#5B6B8C" /></marker>
          </defs>
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            {graph.edges.map((edge) => {
              const a = pos.get(edge.source_node_id), b = pos.get(edge.target_node_id)
              if (!a || !b) return null
              const st = EDGE[edge.edge_type] || EDGE.related
              return <line key={edge.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={st.stroke}
                strokeWidth={edge.edge_type === 'contrast' ? 1.6 : 1.3} strokeDasharray={st.dash}
                markerEnd={st.arrow ? (edge.edge_type === 'prerequisite' ? 'url(#arrow-accent)' : 'url(#arrow-slate)') : undefined} opacity={0.85} />
            })}
            {nodes.map((n) => {
              const p = pos.get(n.id)!
              const status = nodeStatus(n)
              const width = Math.max(96, n.canonical_name.length * 9 + 34)
              return <g key={n.id} transform={`translate(${p.x},${p.y})`} className={'gnode ' + status}
                onClick={(e) => { e.stopPropagation(); pick(n) }}>
                <rect x={-width / 2} y={-18} width={width} height={36} rx={12}
                  fill="var(--bg-paper)" stroke={status === 'confirmed' ? 'var(--ok)' : status === 'confused' ? 'var(--danger)' : 'var(--border-strong)'} strokeWidth={1.4} />
                <text x={0} y={5} textAnchor="middle" fontFamily="var(--font-serif)" fontSize={13} fill="var(--ink)">{n.canonical_name}</text>
                {status === 'confused' && <circle cx={width / 2 - 4} cy={-16} r={4} fill="var(--danger)" />}
              </g>
            })}
          </g>
        </svg>
        <div className="graphlegend">
          {Object.entries(EDGE_LABEL).map(([key, label]) => <span key={key}><i style={{ borderColor: EDGE[key].stroke, borderTopStyle: EDGE[key].dash ? 'dashed' : 'solid' }} />{label}</span>)}
        </div>
        {selected && (
          <aside className="graphdrawer">
            <div className="line"><b>{selected.canonical_name}</b><button className="end" onClick={() => pick(null)}><X /></button></div>
            <p>提及 {selected.mention_count} · 已确认 {selected.confirmed_count} · 疑问 {selected.confused_count}</p>
            <small>位置：{selected.page_or_slide || '—'}</small>
            <h4>关联边</h4>
            {graph.edges.filter((e) => e.source_node_id === selected.id || e.target_node_id === selected.id).map((e) => {
              const other = e.source_node_id === selected.id ? byId.get(e.target_node_id) : byId.get(e.source_node_id)
              return <div className="grayline" key={e.id}><span>{EDGE_LABEL[e.edge_type]}</span> {other?.canonical_name || '—'}</div>
            })}
            <button className="primary" onClick={() => { const page = Number(selected.page_or_slide) || 1; open(cid, page) }}><Crosshair />回到工作台定位</button>
          </aside>
        )}
      </div>
    </div>
  )
}
