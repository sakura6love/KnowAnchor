import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X, BookOpen } from 'lucide-react'
import { api, type Props, type Entry, concept } from '../lib/api'
export function Empty({
  title,
  children,
}: {
  title: string
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <BookOpen />
      <h3>{title}</h3>
      {children}
    </div>
  )
}
export function Waiting({ title = '正在加载' }: { title?: string }) {
  const [elapsed, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div role="status" className="waiting">
      {title} · {elapsed}s<div />
      <div />
    </div>
  )
}
export function Modal({
  children,
  close,
}: {
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(event) => {
        if (event.target === ref.current) close()
      }}
    >
      <article>
        <button className="close" aria-label="关闭" onClick={close}>
          <X />
        </button>
        {children}
      </article>
    </dialog>
  )
}
export function MemoryForm({
  props,
  row,
  close,
}: {
  props: Props
  row?: Entry
  close: () => void
}) {
  const [saving, set] = useState(false)
  const [error, warn] = useState('')
  return (
    <Modal close={close}>
      <h2>修正并记住老师说法</h2>
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          const values = Object.fromEntries(new FormData(event.currentTarget))
          set(true)
          try {
            await api(props.cid + '/aliases', values)
            props.toast('已添加课程记忆')
            close()
            await props.refresh()
          } catch (error) {
            warn(String(error))
          } finally {
            set(false)
          }
        }}
      >
        <label>
          课堂表达
          <input
            name="phrase"
            required
            minLength={2}
            maxLength={64}
            defaultValue={row?.text.slice(0, 64)}
          />
        </label>
        <label>
          教材英文术语
          <input
            name="term"
            required
            minLength={2}
            maxLength={100}
            defaultValue={concept(row)}
          />
        </label>
        <label>
          作用范围
          <select
            name="chapter"
            defaultValue={row?.result?.candidates[0]?.chapter || ''}
          >
            <option value="">本课程</option>
            {props.state.chapters.map((chapter) => (
              <option key={chapter}>{chapter}</option>
            ))}
          </select>
        </label>
        <label>
          上下文关键词
          <input
            name="context_hint"
            maxLength={300}
            placeholder="可选，用于区分相似表达"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={saving}>
          {saving ? '正在保存…' : '保存记忆'}
        </button>
      </form>
    </Modal>
  )
}
