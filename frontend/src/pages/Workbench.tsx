import { useState, useEffect, useRef, type PointerEvent } from 'react'
import {
  AudioLines,
  Search,
  ChevronLeft,
  ChevronRight,
  Bookmark,
  ArrowUp,
  Play,
  Pause,
  ScanLine,
  Headphones,
  Quote,
  PenLine,
  ChevronDown,
  LocateFixed,
  Waypoints,
} from 'lucide-react'
import { type Props, type Entry, labels, concept, clock, compareSentence, type CompareResult } from '../lib/api'
import { apiUrl } from '../lib/platform'
import { Reader } from '../components/Reader'
import { Waiting, Modal, MemoryForm, Empty } from '../components/UI'
import WaveSurfer from 'wavesurfer.js'
function Wave({ url, signal }: { url: string; signal: number }) {
  const container = useRef<HTMLDivElement>(null),
    player = useRef<WaveSurfer | null>(null)
  const [playing, toggle] = useState(false),
    [error, fail] = useState(false)
  useEffect(() => {
    const wave = WaveSurfer.create({
      container: container.current!,
      height: 34,
      waveColor: '#C7D2CE',
      progressColor: '#0F6B60',
      barWidth: 2,
      barGap: 2,
    })
    player.current = wave
    wave.on('play', () => toggle(true))
    wave.on('pause', () => toggle(false))
    wave.on('error', () => fail(true))
    void wave.load(url).catch(() => fail(true))
    return () => wave.destroy()
  }, [url])
  useEffect(() => {
    if (signal) void player.current?.playPause().catch(() => fail(true))
  }, [signal])
  return (
    <div className="audio">
      {!error && (
        <button
          title="播放与暂停"
          onClick={() => void player.current?.playPause().catch(() => fail(true))}
        >
          {playing ? <Pause /> : <Play />}
        </button>
      )}
      <div ref={container} />
      {error && <small className="audio-note">纯文本记录 · 暂无绑定原声</small>}
    </div>
  )
}
function Badge({ row }: { row: Entry }) {
  const value = row.result?.status
  return value ? (
    <span className={'pill ' + value}>
      <i />
      {labels[value]}
    </span>
  ) : (
    <small>
      {row.kind === 'question'
        ? '疑问'
        : row.kind === 'photo'
          ? '板书'
          : '待处理'}
    </small>
  )
}
export function Workbench(props: Props & { demo: string[] }) {
  const { state, cid, queue, busy, send, demo, page: targetPage } = props
  const [selected, select] = useState(''),
    [filter, choose] = useState('全部'),
    [search, find] = useState(''),
    [index, pick] = useState(0)
  const [input, edit] = useState(''),
    [step, next] = useState(0),
    [closed, hide] = useState(false),
    [memory, form] = useState(false)
  const [focus, locate] = useState(0),
    [play, signal] = useState(0),
    [image, light] = useState(''),
    [reason, why] = useState(''),
    [compare, setCompare] = useState<CompareResult | null>(null),
    [cmpBusy, setCmpBusy] = useState(false)
  const grid = useRef<HTMLDivElement>(null),
    scroll = useRef<HTMLDivElement>(null)
  const rowRef = useRef<string | undefined>(undefined)
  const rows: Entry[] = [
    ...state.events,
    ...queue.filter(
      (draft) => !state.events.some((row) => row.id === draft.id),
    ),
  ].sort((first, second) => first.time - second.time)
  const visible = rows.filter(
    (row) =>
      (filter === '全部' ||
        (filter === '没听懂'
          ? row.kind === 'question'
          : row.result && labels[row.result.status] === filter)) &&
      (row.text + ' ' + concept(row))
        .toLowerCase()
        .includes(search.toLowerCase()),
  )
  const row = visible.find((item) => item.id === selected) || visible.at(-1)
  rowRef.current = row?.id
  const position = row ? visible.indexOf(row) : -1
  const recentContext = [...rows].reverse().find((item) => (item.kind === 'text' || item.kind === 'audio') && item.text)
  const result = row?.result,
    hit = result?.candidates[index] || result?.candidates[0]
  const audio = rows.filter((item) => item.kind === 'audio' && item.media)
  const track = row?.kind === 'audio' ? row : audio.at(-1)
  const draft = queue.find((item) => item.id === busy)
  const photos = rows.filter(
    (item) =>
      item.kind === 'photo' &&
      item.media &&
      row &&
      item.session === row.session &&
      Math.abs(row.time - item.time) <= 120000,
  )
  function navigate(id = '') {
    select(id)
    pick(0)
    locate((value) => value + 1)
  }
  useEffect(() => {
    scroll.current
      ?.querySelector('.selected')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [row?.id, row?.revision])
  function resize(event: PointerEvent, side: string) {
    const root = grid.current!,
      rect = root.getBoundingClientRect(),
      target = event.currentTarget as HTMLElement
    target.setPointerCapture(event.pointerId)
    target.onpointermove = (move) => {
      const width =
        side === 'left' ? move.clientX - rect.left : rect.right - move.clientX
      root.style.setProperty(
        '--' + side,
        Math.min(rect.width * 0.34, Math.max(275, width)) + 'px',
      )
    }
    target.onlostpointercapture = () => (target.onpointermove = null)
  }
  async function submit(text: string) {
    if (!text.trim()) return
    await send('text', text.trim())
    choose('全部')
    find('')
    navigate()
    edit('')
  }
  async function openCompare(target?: Entry) {
    if (!target) return
    setCompare(null)
    setCmpBusy(true)
    try {
      const result = await compareSentence(cid, { utterance_id: target.id, text: target.text })
      if (rowRef.current === target.id) setCompare(result)
    } catch (error) {
      props.toast(String(error))
    } finally {
      setCmpBusy(false)
    }
  }
  useEffect(() => {
    setCompare(null)
  }, [row?.id])
  // 从概念图谱/疑问诊所跳转过来时，先选中命中的课堂记录与候选，再把教材翻到目标页。
  useEffect(() => {
    if (!targetPage || targetPage < 1) return
    for (const entry of state.events) {
      const pos = entry.result?.candidates?.findIndex((c) => String(c.page) === String(targetPage)) ?? -1
      if (pos >= 0) {
        select(entry.id)
        pick(pos)
        locate((value) => value + 1)
        break
      }
    }
  }, [targetPage, cid, state.events])
  return (
    <main ref={grid} className={'desk ' + (closed ? 'closed' : '')}>
      <section className="flow">
        <div className="bar">
          <AudioLines />
          <b>课堂时间轴</b>
          <small className="count">{rows.length}</small>
          <button
            className="end"
            title="没听懂"
            onClick={() => send('question', '没听懂 · 待回顾', undefined, undefined, recentContext?.id)}
          >
            <Bookmark />
          </button>
        </div>
        <div className="trajectory">
          {rows.map((item) => {
            const value = item.kind === 'question' ? 'mark' : (item.result?.status || 'unmatched')
            return <button key={item.id} className={'tdot ' + value}
              title={clock(item.time) + ' · ' + (concept(item) || item.text || '')}
              onClick={() => navigate(item.id)} />
          })}
        </div>
        <div className="filters">
          <label>
            <Search />
            <input
              placeholder="搜索原话或概念"
              value={search}
              onChange={(event) => {
                find(event.target.value)
                navigate()
              }}
            />
          </label>
          <div className="tabs">
            {['全部', ...Object.values(labels), '没听懂'].map((option) => (
              <button
                key={option}
                className={option === filter ? 'active' : ''}
                onClick={() => {
                  choose(option)
                  navigate()
                }}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        {track?.media ? (
          <Wave url={apiUrl(track.media)} signal={play} />
        ) : (
          <div className="step">
            <button
              title="上一句"
              disabled={position < 1}
              onClick={() => navigate(visible[position - 1].id)}
            >
              <ChevronLeft />
            </button>
            <span>
              {row ? clock(row.time) : '--:--:--'}　 ·　{position + 1} /{' '}
              {visible.length}
            </span>
            <button
              title="下一句"
              disabled={position >= visible.length - 1}
              onClick={() => navigate(visible[position + 1].id)}
            >
              <ChevronRight />
            </button>
          </div>
        )}
        <div className="timeline" ref={scroll}>
          {!visible.length && (
            <Empty title={rows.length ? '没有匹配的记录' : '从一句讲解开始'}>
              {rows.length
                ? '试试切换筛选条件'
                : '输入课堂原话，或点击下方演示样例。'}
            </Empty>
          )}
          {visible.map((item) => (
            <div
              key={item.id + '-' + item.revision}
              className={
                'entry ' +
                (row === item ? 'selected ' : '') +
                (item.result?.backfill_update ? 'changed' : '')
              }
            >
              <button className="segment" onClick={() => navigate(item.id)}>
                <span className="line">
                  <small>{clock(item.time)}</small>
                  <Badge row={item} />
                  <small className="end">
                    {item.state === 'refined'
                      ? '已精校'
                      : item.state === 'stored'
                        ? '已保存'
                        : busy === item.id
                          ? '同步中'
                          : '离线草稿'}
                  </small>
                </span>
                <span>
                  {item.kind === 'question' && <Bookmark />}
                  {item.text}
                </span>
                {concept(item) && (
                  <span className="token">{concept(item)}</span>
                )}
              </button>
              {item.result?.backfill_update && (
                <button
                  className="change"
                  onClick={() => why(item.result!.backfill_update!.reason)}
                >
                  已根据后文更新：待确认 → 已确认
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="compose">
          {draft && <Waiting key={draft.id} title="正在检索与核验教材证据" />}
          <textarea
            maxLength={2000}
            value={input}
            placeholder="输入课堂原话，按 Enter 发送…"
            onChange={(event) => edit(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                void submit(input)
              }
            }}
          />
          <div className="line">
            {cid === 1 && demo.length > 0 ? (
              <button
                disabled={!!draft}
                onClick={async () => {
                  await submit(demo[step])
                  next((step + 1) % demo.length)
                }}
              >
                <Play />
                演示样例 · {step + 1}/{demo.length}
              </button>
            ) : (
              <small>Shift + Enter 换行</small>
            )}
            <button
              className="primary end"
              title="发送"
              disabled={!input.trim()}
              onClick={() => submit(input)}
            >
              <ArrowUp />
            </button>
          </div>
        </div>
      </section>
      <div className="grip" onPointerDown={(event) => resize(event, 'left')} />
      <Reader
        cid={cid}
        tree={state.tree}
        hit={hit}
        initialPage={targetPage}
        focus={row?.id + ':' + index + ':' + focus}
        collapse={() => hide(!closed)}
      />
      {!closed && (
        <>
          <div
            className="grip"
            onPointerDown={(event) => resize(event, 'right')}
          />
          <section className="evidence">
            <div className="bar">
              <ScanLine />
              <b>知识证据</b>
            </div>
            {row ? (
              <article key={row.id + ':' + row.revision}>
                <Badge row={row} />
                {(() => {
                  const label = concept(row)
                  const status = row.result?.status
                  const candidate = hit?.concept || row.result?.candidates?.[0]?.concept
                  if (label) return <h1>{label}</h1>
                  if (status === 'pending' || status === 'unmatched') {
                    return (
                      <>
                        <h1>{status === 'unmatched' ? '暂无对应概念' : '待确认概念'}</h1>
                        {candidate && <p className="evidence-sub">候选概念：{candidate}</p>}
                        {row.text && <p className="evidence-sub">{row.text}</p>}
                      </>
                    )
                  }
                  return <h1>{row.text}</h1>
                })()}
                {result?.reranked && <span className="tag reranked">语义重排确认</span>}
                {row.id === busy ? (
                  <Waiting title="正在核验教材" />
                ) : (
                  <p>{result?.reason}</p>
                )}
                {hit && (
                  <>
                    <div className="quote">
                      <div className="line">
                        <Quote />
                        {({ textbook: '教材', slides: '课件', handout: '讲义', glossary: '词表' } as Record<string, string>)[result?.doc_role || ''] || '教材'}
                        <button className="end" onClick={() => locate(focus + 1)}>
                          <LocateFixed />
                          {result?.source_label || 'p. ' + hit.page}
                        </button>
                      </div>
                      <blockquote>{hit.quote}</blockquote>
                      <small>{hit.chapter}</small>
                    </div>
                    {result?.confusable_concepts && result.confusable_concepts.length > 0 && (
                      <div className="confusable">
                        易混辨析：{result.confusable_concepts.map((name) => <span className="pill" key={name}>{name}</span>)}
                      </div>
                    )}
                  </>
                )}
                <div className="actions">
                  <button
                    disabled={!row.media || row.kind !== 'audio'}
                    onClick={() => signal(play + 1)}
                  >
                    <Headphones />
                    回听原声
                  </button>
                  <button disabled={!row || cmpBusy} onClick={() => void openCompare(row)}>
                    <Waypoints />
                    {cmpBusy ? '对照中…' : '三路对照'}
                  </button>
                  <button
                    onClick={() =>
                      send(
                        'question',
                        '没听懂 · ' + row.text.slice(0, 90),
                        undefined,
                        row.time + 1,
                        row.id,
                      )
                    }
                  >
                    <Bookmark />
                    没听懂
                  </button>
                </div>
                {photos.map((photo) => (
                  <button key={photo.id} onClick={() => light(photo.media!)}>
                    <img src={apiUrl(photo.media)} alt="附近两分钟板书" />
                  </button>
                ))}
                {result && (
                  <details>
                    <summary>
                      查看判断依据与候选 <ChevronDown />
                    </summary>
                    <div className="unfold">
                      <p>
                        {result.relation} · {result.sources.join(' / ')} ·{' '}
                        {result.confidence_level}
                      </p>
                      <small>{result.mode}</small>
                      {hit?.score_breakdown &&
                        Object.entries({
                          S_fused: '语义',
                          S_context: '上下文',
                          S_chapter: '章节',
                          S_graph: '关联',
                          S_history: '历史',
                        }).map(([key, label]) => {
                          const value = hit.score_breakdown![key]
                          return (
                            <div className="score" key={key}>
                              <span>{label}</span>
                              <meter min={0} max={1} value={value ?? 0} />
                              {value?.toFixed(2) ?? '—'}
                            </div>
                          )
                        })}
                      {result.candidates.slice(0, 3).map((candidate, pos) => (
                        <button
                          className={
                            'candidate ' + (index === pos ? 'active' : '')
                          }
                          key={pos}
                          onClick={() => {
                            pick(pos)
                            locate(focus + 1)
                          }}
                        >
                          P.{candidate.page} · {candidate.quote.slice(0, 72)}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                <button className="fix" onClick={() => form(true)}>
                  <PenLine />
                  修正并记住老师说法
                </button>
              </article>
            ) : (
              <Empty title="等待课堂线索">
                选择一条记录，查看术语、原文与判断依据。
              </Empty>
            )}
          </section>
        </>
      )}
      {compare && (
        <Modal close={() => setCompare(null)}>
          <h2>同句三路对照</h2>
          <div className="compare-grid">
            <div className="cmpcol">
              <h4>普通字面直译</h4>
              <small>{compare.naive_translate?.mode || '—'}</small>
              <p>{compare.naive_translate?.translation || '—'}</p>
            </div>
            <div className="cmpcol">
              <h4>标准静态 RAG</h4>
              <small>单句 Top-1</small>
              <blockquote className="quote">{compare.static_rag?.top1?.quote || '无候选'}</blockquote>
              <small>{compare.static_rag?.top1 ? 'p.' + compare.static_rag.top1.page + ' · ' + compare.static_rag.top1.chapter : '—'}</small>
            </div>
            <div className="cmpcol full">
              <h4>知锚完整引擎</h4>
              <small>{compare.knowanchor_full?.mode || '—'} · {compare.cached ? '缓存命中' : '实时计算'}</small>
              <p>{compare.knowanchor_full?.reason || '—'}</p>
              {compare.knowanchor_full?.reranked && <span className="tag reranked">语义重排确认</span>}
              {compare.knowanchor_full?.confusable_concepts?.length > 0 && (
                <div className="confusable">易混：{compare.knowanchor_full.confusable_concepts.join('、')}</div>
              )}
              <small>状态：{(labels as Record<string, string>)[compare.knowanchor_full?.status || 'unmatched']}</small>
            </div>
          </div>
          <small>{compare.cached ? '缓存命中' : '实时计算'} · {compare.doc_fingerprint}</small>
        </Modal>
      )}
      {memory && (
        <MemoryForm props={props} row={row} close={() => form(false)} />
      )}
      {image && (
        <Modal close={() => light('')}>
          <img src={image} alt="板书" />
        </Modal>
      )}
      {reason && (
        <Modal close={() => why('')}>
          <h2>后文更新依据</h2>
          {reason}
        </Modal>
      )}
    </main>
  )
}
