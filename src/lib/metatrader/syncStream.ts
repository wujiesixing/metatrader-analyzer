import { isRecord } from '../workspaceValidation.ts'
import { bridgeFailure, bridgeResponseError } from './bridgeError.ts'

const frameLimit = 1 << 20
const streamLimit = 256 << 20
const partLimit = 4094 // plus begin and end
const staleAge = 15 * 60_000
const stageName = 'metatrader-analyzer-sync-stage'
let lastSweep = -Infinity

// An interrupted tab may never stream another large account. Sweep stale
// batches on regular roster checks too, without creating a database on first use.
export async function sweepSyncStages() {
  if (performance.now() - lastSweep < staleAge) return
  lastSweep = performance.now()
  try {
    if (!globalThis.indexedDB?.databases) return
    const databases = await indexedDB.databases()
    if (databases.some(database => database.name === stageName)) {
      const stage = await stageParts()
      await stage.discard()
    }
  } catch {
    // The next staged write sweeps again if database enumeration is unavailable.
  }
}

async function availableSpace() {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate()
    if (estimate?.quota !== undefined && estimate.usage !== undefined) return estimate.quota - estimate.usage
  } catch {
    // Some browsers only report exhaustion when a transaction aborts.
  }
  return Infinity
}

/** A transaction never spans a network read. Keep anonymous, uncommitted frames
 * out of the application database. Each run owns its own range, even across tabs. */
async function stageParts() {
  let db: IDBDatabase | undefined
  if (!globalThis.crypto?.subtle || !globalThis.crypto.randomUUID) throw bridgeFailure('sync_storage_failed')
  const id = crypto.randomUUID()
  const start = Date.now()
  const memory: Uint8Array[] = []
  let size = 0

  function request<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
      const tx = db!.transaction('frames', mode)
      tx.onabort = () => reject(tx.error)
      const result = operation(tx.objectStore('frames'))
      tx.oncomplete = () => resolve(result.result)
    })
  }

  try {
    if (globalThis.indexedDB) {
      db = await new Promise<IDBDatabase>((resolve, reject) => {
        let blocked = false
        const opening = indexedDB.open(stageName, 1)
        opening.onupgradeneeded = () => opening.result.createObjectStore('frames')
        opening.onerror = () => reject(opening.error)
        opening.onblocked = () => {
          blocked = true
          reject(bridgeFailure('sync_storage_failed'))
        }
        opening.onsuccess = () => blocked ? opening.result.close() : resolve(opening.result)
      })
      db.onversionchange = () => db?.close()
      await request('readwrite', store => store.delete(IDBKeyRange.upperBound([start - staleAge])))
    }
  } catch {
    db?.close()
    throw bridgeFailure('sync_storage_failed')
  }

  const available = db ? await availableSpace() : 8 * 1024 * 1024
  return {
    async put(seq: number, line: Uint8Array) {
      size += line.byteLength
      if (size > available) throw bridgeFailure('sync_storage_failed')
      if (!db) {
        // Some private browsing environments disable IndexedDB entirely.
        memory[seq] = line
        return
      }
      try {
        await request('readwrite', store => store.add(line, [start, id, seq]))
      } catch {
        throw bridgeFailure('sync_storage_failed')
      }
    },
    async get(seq: number): Promise<Uint8Array<ArrayBuffer>> {
      try {
        const data = db ? await request('readonly', store => store.get([start, id, seq])) : memory[seq]
        if (!(data instanceof Uint8Array)) throw bridgeFailure('sync_storage_failed')
        return data as Uint8Array<ArrayBuffer>
      } catch {
        throw bridgeFailure('sync_storage_failed')
      }
    },
    async discard() {
      memory.length = 0
      if (!db) return
      try {
        await request('readwrite', store => store.delete(IDBKeyRange.bound([start, id], [start, id, partLimit])))
      } catch {
        // A crashed tab or interrupted cleanup is swept on the next sync.
      } finally {
        db.close()
      }
    },
  }
}

function invalid(): never {
  throw bridgeFailure('history_unavailable')
}

const decoder = new TextDecoder('utf-8', { fatal: true })

function frame(line: Uint8Array): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(decoder.decode(line))
    if (isRecord(data)) return data
  } catch {}
  return invalid()
}

async function* readLines(stream: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = stream.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const buffer = new Uint8Array(frameLimit)
  let used = 0
  let length = 0
  let complete = false
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > streamLimit) throw bridgeFailure('history_too_large')
      let offset = 0
      while (offset < value.length) {
        const lf = value.indexOf(10, offset)
        const next = lf < 0 ? value.length : lf + 1
        if (used + next - offset > frameLimit) throw bridgeFailure('history_too_large')
        buffer.set(value.subarray(offset, next), used)
        used += next - offset
        offset = next
        if (lf < 0) break
        yield buffer.slice(0, used)
        used = 0
      }
    }
    if (used) invalid()
    complete = true
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }
}

const tables = ['orders', 'deals', 'closed', 'positions'] as const
type Table = typeof tables[number]

function isTable(table: unknown): table is Table {
  return tables.some(name => name === table)
}

/** The digest covers each exact UTF-8 part line including LF. Hash the binary
 * SHA-256 leaves in sequence so Web Crypto only needs 32 bytes per part. */
export async function readSyncStream(
  stream: ReadableStream<Uint8Array>,
  validateHeader: (header: Record<string, unknown>) => void,
  progress: () => void,
  signal: AbortSignal,
) {
  let stage: Awaited<ReturnType<typeof stageParts>> | undefined
  let begin: Record<string, unknown> | undefined
  let end: Record<string, unknown> | undefined
  let parts = 0
  try {
    for await (const line of readLines(stream, signal)) {
      progress()
      if (end) invalid()
      const item = frame(line)
      if (!begin) {
        if (item.type !== 'begin') invalid()
        validateHeader(item)
        begin = item
        continue
      }
      if (item.batchId !== begin.batchId) invalid()
      if (item.type === 'error') throw bridgeResponseError(item, 409)
      if (item.type === 'end') {
        if (item.parts !== parts || typeof item.digest !== 'string' || !/^[0-9a-f]{64}$/.test(item.digest)) invalid()
        end = item
        continue
      }
      if (parts >= partLimit) throw bridgeFailure('history_too_large')
      if (item.type !== 'part' || item.seq !== parts || !isTable(item.table) ||
          typeof item.schema !== 'string' || !Array.isArray(item.rows) || !item.rows.length || item.rows.length > 2000) invalid()
      stage ??= await stageParts()
      await stage.put(parts++, line)
    }

    // A successful end record is insufficient without normal EOF.
    if (!begin || !end || !isRecord(end.history) || !isRecord(end.positions) || !isRecord(begin.identity) ||
        !isRecord(end.rows)) invalid()
    const history = { ...end.history }
    const positions = { ...end.positions }
    if (tables.some(table => table in history) || 'schema' in positions || 'rows' in positions) invalid()
    const mt5 = begin.identity.platform === 'mt5'
    const collected = new Map<Table, { schema: string; rows: unknown[] }>()
    if (history.mode !== 'unchanged') {
      if (mt5) {
        collected.set('orders', { schema: 'mt5.orders.1', rows: [] })
        collected.set('deals', { schema: 'mt5.deals.1', rows: [] })
      } else collected.set('closed', { schema: 'mt4.closed.1', rows: [] })
    }
    if (positions.mode !== 'unchanged') collected.set('positions', { schema: 'positions.1', rows: [] })
    const hashes = new Uint8Array(parts * 32)
    for (let seq = 0; seq < parts; seq++) {
      progress()
      const data = await stage!.get(seq)
      hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), seq * 32)
      const part = frame(data)
      if (part.type !== 'part' || part.seq !== seq || part.batchId !== begin.batchId ||
          !isTable(part.table) || !Array.isArray(part.rows)) invalid()
      const table = collected.get(part.table)
      if (!table || table.schema !== part.schema) invalid()
      for (const row of part.rows) table.rows.push(row)
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', hashes))
    if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== end.digest) invalid()
    if (Object.keys(end.rows).length !== collected.size) invalid()
    for (const [name, table] of collected) {
      if (end.rows[name] !== table.rows.length) invalid()
      if (name === 'positions') Object.assign(positions, table)
      else history[name] = table
    }
    return { ...begin, history, positions, specs: end.specs, check: end.check,
      capturedAtMs: end.capturedAtMs, nextCursor: end.nextCursor }
  } finally {
    await stage?.discard()
  }
}
