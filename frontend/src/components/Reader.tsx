import { useEffect, useRef, useState } from 'react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
  MoveHorizontal,
  BookOpen,
  PanelRight,
  ScanLine,
} from 'lucide-react'
import type { Hit, State } from '../lib/api'
import { apiUrl } from '../lib/platform'
import { Waiting } from './UI'
GlobalWorkerOptions.workerSrc = worker
export function loadBook(cid: number) {
  return getDocument(apiUrl('/api/' + cid + '/book'))
}
export function Reader({
  cid,
  hit,
  focus,
  initialPage,
  tree,
  collapse,
}: {
  cid: number
  hit?: Hit
  focus: string
  initialPage?: number
  tree: State['tree']
  collapse: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    mark = useRef<HTMLElement>(null),
    viewport = useRef<HTMLDivElement>(null)
  const [doc, loaded] = useState<PDFDocumentProxy>(),
    [page, go] = useState(1),
    [zoom, scale] = useState(100),
    [ready, drawn] = useState(0)
  const [error, fail] = useState(false),
    [attempt, retry] = useState(0),
    [width, size] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver((entries) =>
      size(Math.round(entries[0].contentRect.width)),
    )
    observer.observe(viewport.current!)
    const task = loadBook(cid)
    let closed = false
    task.promise
      .then((value) => {
        if (!closed) loaded(value)
      })
      .catch(() => {
        if (!closed) fail(true)
      })
    return () => {
      observer.disconnect()
      closed = true
      void task.destroy()
    }
  }, [cid, attempt])
  useEffect(() => {
    if (!doc || !width) return
    let closed = false,
      cancel: (() => void) | undefined
    doc
      .getPage(page)
      .then(async (sheet) => {
        if (closed) return
        const ratio = Math.min(3, window.devicePixelRatio || 1)
        const view = sheet.getViewport({
          scale:
            Math.min(4600 / ratio, (width * zoom) / 100) /
            sheet.getViewport({ scale: 1 }).width,
        })
        const element = canvas.current!
        element.width = Math.round(view.width * ratio)
        element.height = Math.round(view.height * ratio)
        const task = sheet.render({
          canvas: element,
          viewport: view,
          transform: [ratio, 0, 0, ratio, 0, 0],
        })
        cancel = () => task.cancel()
        await task.promise
        if (!closed) drawn(page)
      })
      .catch(() => {
        if (!closed) fail(true)
      })
    return () => {
      closed = true
      cancel?.()
    }
  }, [doc, width, page, zoom])
  useEffect(() => {
    if (hit) go(hit.page)
  }, [focus, hit?.page])
  useEffect(() => {
    if (initialPage && initialPage > 0) go(initialPage)
  }, [initialPage])
  useEffect(() => {
    if (ready !== page) return
    if (mark.current)
      mark.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'center',
      })
    else viewport.current?.scrollTo(0, 0)
  }, [ready, page, focus, zoom])
  const [left, top, w, h] = hit?.bbox || []
  const count = doc?.numPages || 1
  return (
    <section className="reader">
      <div className="bar">
        <BookOpen />
        <b>教材原文</b>
        <select
          aria-label="章节"
          value=""
          onChange={(event) => go(+event.target.value)}
        >
          <option value="">章节目录</option>
          {tree
            .filter((node) => node.page > 0 && node.page <= count)
            .map((node, index) => (
              <option key={index} value={node.page}>
                {node.title}
              </option>
            ))}
        </select>
        <button className="end" title="收起或展开证据栏" onClick={collapse}>
          <PanelRight />
        </button>
      </div>
      <div className="controls">
        <button
          title="上一页"
          disabled={page === 1}
          onClick={() => go(page - 1)}
        >
          <ChevronLeft />
        </button>
        <input
          aria-label="页码"
          key={page}
          defaultValue={page}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
          onBlur={(event) => {
            const dest = Math.min(
              count,
              Math.max(1, Math.round(+event.target.value) || page),
            )
            event.target.value = String(dest)
            go(dest)
          }}
        />{' '}
        / {doc?.numPages || '…'}
        <button
          title="下一页"
          disabled={page === count}
          onClick={() => go(page + 1)}
        >
          <ChevronRight />
        </button>
        <i />
        <button
          title="缩小"
          disabled={zoom <= 60}
          onClick={() => scale(zoom - 10)}
        >
          <Minus />
        </button>
        {zoom}%
        <button
          title="放大"
          disabled={zoom >= 200}
          onClick={() => scale(zoom + 10)}
        >
          <Plus />
        </button>
        <button title="适应宽度" onClick={() => scale(100)}>
          <MoveHorizontal />
        </button>
      </div>
      <div ref={viewport} className="viewport">
        {error ? (
          <button
            onClick={() => {
              fail(false)
              loaded(undefined)
              retry(attempt + 1)
            }}
          >
            重新加载教材
          </button>
        ) : (
          ready !== page && <Waiting title="正在绘制教材" />
        )}
        <div
          className="sheet"
          style={{
            width: zoom + '%',
            visibility: ready === page ? 'visible' : 'hidden',
          }}
        >
          <canvas ref={canvas} />
          {hit?.page === page && Array.isArray(hit?.bbox) && hit.bbox.length === 4 && (
            <mark
              key={focus}
              ref={mark}
              style={{
                left: (left * 100 - 0.4) + '%',
                top: (top * 100 - 0.15) + '%',
                width: (w * 100 + 1.0) + '%',
                height: (h * 100 + 0.3) + '%',
              }}
            />
          )}
        </div>
      </div>
      <footer>
        <ScanLine />
        {hit?.page === page
          ? '已定位至第 ' + page + ' 页 · ' + (hit.concept || hit.chapter)
          : '自由阅读 · 第 ' + page + ' 页'}
      </footer>
    </section>
  )
}
