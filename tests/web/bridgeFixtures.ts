/** Encode the importer fixtures used by the workspace tests as public v2 HTTP responses. */
type Fixture = Record<string, any>

function health({ id, platform, status, checkedAt, readerVersion, readerOutdated }: Fixture) {
  return { id, platform, status, checkedAtMs: checkedAt == null ? null : checkedAt * 1000, readerVersion, readerOutdated }
}

export function wireRoster(value: Fixture) {
  const { bridgeId, bridgeVersion = '2.0.0', sources, pending = [], complete = true, rosterRevision = 'r1' } = value
  return {
    bridgeId, bridgeVersion, protocol: 2, complete, rosterRevision,
    accounts: sources.map((source: Fixture) => {
      const { id, platform, login, server, terminals, account, watermark } = source
      return {
        accountId: id, platform, login, server, currency: account?.currency ?? null,
        bindingRevision: source.bindingRevision ?? 'b1', health: (terminals ?? [source]).map(health),
        live: account && source.status === 'ready' ? {
          sampledAtMs: (source.checkedAt || 1) * 1000,
          balance: account.balance, equity: account.equity, floating: account.profit, credit: account.credit,
          watermark,
        } : null,
      }
    }),
    pending: pending.map(health),
  }
}

function ms(time: string | undefined, raw?: number) {
  return raw || (time ? Date.parse(time.replaceAll('.', '-').replace(' ', 'T') + 'Z') : null)
}

export function wireSync(value: Fixture, options: { cursor?: string; full?: boolean } = {}) {
  const { bridgeId, sourceId, platform, captured, snapshot: frame } = value
  const { account, tables, ordersTotal, dealsTotal, historyTotal, closedTotal } = frame
  const { login, server, currency, balance, equity, profit, credit = 0 } = account
  const mt5 = platform === 'mt5'
  const delta = frame.mode === 'delta' && !options.full
  const mt4 = frame.orders ?? []
  const values: Fixture = { ...frame.symbolSpecs }
  const positions = mt5 ? tables.positions.rows.map((r: any[]) =>
    [r[0], r[1], ms(r[2], r[3]), r[4], r[5], r[6], r[7], r[8], r[9], null, r[10], r[11], r[12]]) :
    mt4.filter((r: Fixture) => !r.closeTime && r.type < 2).map((r: Fixture) => [
      r.ticket, r.ticket, ms(r.openTime), r.symbol, r.type ? 'sell' : 'buy', r.volume, r.openPrice,
      r.closePrice, r.profit, r.commission, r.swap, r.magic, r.comment,
    ])
  const detail = mt5 ? {
    orders: { schema: 'mt5.orders.1', rows: tables.orders.rows.map((r: any[]) => {
      const start = ms(r[2], r[3])
      const point = tables.orders.columns.indexOf('Point')
      const done = tables.orders.columns.indexOf('Time Done MSC')
      if (point >= 0) values[r[4]] = r.slice(point, point + 4)
      return [r[0], r[1], start, r[done] ?? start, r[4], r[5], r[8], r[6], r[7],
        r[12] || null, r[13] || null, r[11] ?? '', r[9], r[10], Object.hasOwn(values, r[4]) ? r[4] : null]
    }) },
    deals: { schema: 'mt5.deals.1', rows: tables.deals.rows.map((r: any[]) => [
      r[0], r[1], r[2], ms(r[3], r[4]), ...r.slice(5),
    ]) },
  } : {
    closed: { schema: 'mt4.closed.1', rows: mt4.filter((r: Fixture) => r.closeTime || r.type >= 6).map((r: Fixture) =>
      [r.ticket, r.type, ms(r.openTime), ms(r.closeTime), r.symbol, r.volume, r.openPrice, r.closePrice,
        r.profit, r.commission, r.swap, r.magic, r.comment]) },
  }
  return {
    protocol: 2, bridgeId, bridgeVersion: value.bridgeVersion ?? '2.0.0', accountId: sourceId,
    identity: { platform, login, server }, verifiedScope: delta ? 'window' : 'full',
    baseCursor: options.cursor ?? null, nextCursor: value.nextCursor ?? 'c' + captured,
    bindingRevision: value.bindingRevision ?? 'b1', capturedAtMs: captured * 1000, batchId: 'batch1',
    history: { ...(delta ? { mode: 'replaceWindow', fromMs: frame.since * 1000, toExclusiveMs: frame.toExclusiveMs ?? 4102444800000 }
      : { mode: 'replaceAll' }), ...detail },
    positions: { mode: 'replace', schema: 'positions.1', rows: positions },
    specs: { mode: 'replace', values },
    check: { currency, balance, equity, floating: profit, credit, ordersTotal, dealsTotal, historyTotal, closedTotal },
  }
}
