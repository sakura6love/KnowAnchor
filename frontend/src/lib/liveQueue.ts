import { openDB, type IDBPDatabase } from 'idb'
import type { Entry } from './api'
import { apiUrl } from './platform'
import type { LiveChunkPayload } from './liveAudio'

/** 实时分块/文本的本地持久队列（独立于旧的整段音频离线队列）。 */
export interface LiveDraft {
  id: string
  cid: number
  kind: 'chunk' | 'text'
  text: string
  time: number
  seq: number
  durationMs: number
  session: string
  blob?: Blob
  mime?: string
  name?: string
  status: 'pending' | 'failed'
  error?: string
  attempts?: number
}

const DB_NAME = 'know-anchor-live'
let dbp: Promise<IDBPDatabase> | null = null

function database(): Promise<IDBPDatabase> {
  if (!dbp) {
    dbp = openDB(DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'id' })
      },
    })
  }
  return dbp
}

function randomId(): string {
  const rnd = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 10)
    : Math.random().toString(36).slice(2, 12)
  return 'live-' + Date.now().toString(36) + '-' + rnd
}

export function newLiveSession(): string {
  return 'live-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
}

function base64ToBlob(base64: string, mime: string): Blob {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

function extension(mime: string): string {
  if (mime.includes('wav')) return 'wav'
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a'
  if (mime.includes('ogg')) return 'ogg'
  return 'webm'
}

/** 进内存后立刻写入 IndexedDB 再尝试上传；断网/WebView 被杀也不会丢分块。 */
export async function enqueueChunk(cid: number, session: string, chunk: LiveChunkPayload): Promise<string> {
  const mime = chunk.mime || 'audio/wav'
  const blob = chunk.blob ?? base64ToBlob(chunk.base64 || '', mime)
  if (!blob.size) throw new Error('音频分块为空')
  const id = randomId()
  const durationMs = Math.max(0, Math.round(chunk.durationMs || 0))
  const draft: LiveDraft = {
    id, cid, kind: 'chunk', text: '', time: chunk.startedAt || (Date.now() - durationMs),
    seq: chunk.seq || 0, durationMs, session, blob, mime,
    name: 'chunk-' + id + '.' + extension(mime), status: 'pending', attempts: 0,
  }
  const db = await database()
  await db.put('drafts', draft)
  return id
}

export async function enqueueText(cid: number, session: string, text: string, time = Date.now()): Promise<string> {
  const id = randomId()
  const draft: LiveDraft = {
    id, cid, kind: 'text', text, time, seq: 0, durationMs: 0, session, status: 'pending', attempts: 0,
  }
  const db = await database()
  await db.put('drafts', draft)
  return id
}

/** 待传分块/文本（只计 pending；失败草稿由 failedCount 单列，避免“待传已清空但显示队列非空”）。 */
export async function pendingCount(cid?: number): Promise<number> {
  const db = await database()
  const rows = (await db.getAll('drafts')) as LiveDraft[]
  return rows.filter((row) => row.status === 'pending' && (cid === undefined || row.cid === cid)).length
}

export async function failedCount(cid?: number): Promise<number> {
  const db = await database()
  const rows = (await db.getAll('drafts')) as LiveDraft[]
  return rows.filter((row) => row.status === 'failed' && (cid === undefined || row.cid === cid)).length
}

export async function discardLive(id: string): Promise<void> {
  const db = await database()
  await db.delete('drafts', id)
}

/** 让被 4xx 永久拒绝的草稿重新尝试（设置页手动“立即补传”时用）。 */
export async function retryFailedLive(): Promise<void> {
  const db = await database()
  const rows = (await db.getAll('drafts')) as LiveDraft[]
  for (const row of rows) {
    if (row.status === 'failed') await db.put('drafts', { ...row, status: 'pending', error: '' })
  }
}

export async function listFailedLive(cid?: number): Promise<LiveDraft[]> {
  const db = await database()
  const rows = (await db.getAll('drafts')) as LiveDraft[]
  return rows.filter((row) => row.status === 'failed' && (cid === undefined || row.cid === cid))
}

type UploadResponse = { event?: Entry; skipped?: boolean; reason?: string }
class UploadError extends Error {
  status: number
  permanent: boolean
  constructor(message: string, status: number) {
    super(message)
    this.name = 'UploadError'
    this.status = status
    this.permanent = [400, 404, 405, 413, 415, 422].includes(status)
  }
}

async function uploadDraft(draft: LiveDraft): Promise<UploadResponse> {
  let res: Response
  if (draft.kind === 'chunk') {
    if (!draft.blob) throw new UploadError('分块文件缺失', 400)
    const form = new FormData()
    form.set('payload', JSON.stringify({
      id: draft.id, time: draft.time, session: draft.session, seq: draft.seq, duration_ms: draft.durationMs,
    }))
    form.set('file', draft.blob, draft.name || 'chunk.webm')
    res = await fetch(apiUrl('/api/' + draft.cid + '/live-chunk'), { method: 'POST', body: form })
  } else {
    res = await fetch(apiUrl('/api/' + draft.cid + '/live-text'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: draft.id, time: draft.time, session: draft.session, text: draft.text }),
    })
  }
  const type = res.headers.get('content-type') || ''
  if (!res.ok) {
    let message = '请求失败（HTTP ' + res.status + '）'
    if (type.includes('application/json')) {
      try { message = (await res.json()).detail || message } catch { /* ignore */ }
    }
    throw new UploadError(message, res.status)
  }
  if (!type.includes('application/json')) throw new UploadError('服务器地址不正确或后端未返回 JSON', 502)
  return (await res.json()) as UploadResponse
}

export interface FlushSummary { items: Entry[]; failed: number }
export type OnLiveItem = (event: Entry) => void

let inFlight: Promise<FlushSummary> | null = null

async function doFlush(cid: number | undefined, onItem?: OnLiveItem): Promise<FlushSummary> {
  const db = await database()
  const rows = (await db.getAll('drafts')) as LiveDraft[]
  rows.sort((a, b) => a.time - b.time || a.seq - b.seq)
  const items: Entry[] = []
  let failed = 0
  for (const draft of rows) {
    if (draft.status === 'failed') { failed += 1; continue }
    if (cid !== undefined && draft.cid !== cid) continue
    try {
      const response = await uploadDraft(draft)
      if (response.skipped) {
        await db.delete('drafts', draft.id)
        continue
      }
      if (!response.event) throw new UploadError('后端响应缺少 event', 502)
      await db.delete('drafts', draft.id)
      items.push(response.event)
      try { onItem?.(response.event) } catch { /* UI 回调异常不影响队列 */ }
    } catch (err) {
      const e = err as UploadError
      if (e && e.permanent) {
        await db.put('drafts', { ...draft, status: 'failed', error: e.message, attempts: (draft.attempts || 0) + 1 })
        failed += 1
        continue
      }
      // 断网 / 5xx / 超时：保留 pending，停止本轮，保证按时间顺序补传。
      break
    }
  }
  return { items, failed }
}

/** 单飞刷新：同一时刻只允许一个补传循环；每条结果完成即回调，不等整批结束。 */
export function flushLive(cid?: number, onItem?: OnLiveItem): Promise<FlushSummary> {
  if (!inFlight) {
    inFlight = doFlush(cid, onItem).finally(() => { inFlight = null })
  }
  return inFlight
}
