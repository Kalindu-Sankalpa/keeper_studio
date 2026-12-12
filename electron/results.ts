import type { Result, Row } from '../shared/types'

// Reserve the names supplied by the database before naming duplicate columns.
export function uniqueColumns(names: string[]) {
  const reserved = new Set(names)
  const used = new Set<string>()
  return names.map((name) => {
    let label = name
    let index = 2
    while (used.has(label) || (label !== name && reserved.has(label))) label = name + ' (' + index++ + ')'
    used.add(label)
    return label
  })
}

export function normalizeValue(value: unknown): unknown {
  if (typeof value === 'bigint') {
    const number = Number(value)
    return Number.isSafeInteger(number) ? number : value.toString()
  }
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array) return new Uint8Array(value)
  if (Array.isArray(value)) return value.map(normalizeValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeValue(item)]))
  }
  return value
}

export function decodeRow(columns: string[], row: unknown[]): Row {
  return Object.fromEntries(columns.map((column, index) => [column, normalizeValue(row[index])]))
}

export function resultSet(
  names: string[],
  rows: unknown[][],
  affected: number,
  limit: number,
  ms: number,
): Result {
  const columns = uniqueColumns(names)
  return {
    columns,
    rows: rows.slice(0, limit).map((row) => decodeRow(columns, row)),
    affected,
    ms,
    truncated: rows.length > limit,
  }
}
