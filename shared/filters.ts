import { marker, quote } from './sql'
import type { Engine } from './types'

export const filterOperators = [
  '=',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'LIKE',
  'NOT LIKE',
  'IN',
  'NOT IN',
  'IS NULL',
  'IS NOT NULL',
] as const
export type FilterOperator = (typeof filterOperators)[number]
export interface TableFilter {
  field: string
  op: string
  value: string
}
export const emptyFilter = (): TableFilter => ({ field: '', op: '=', value: '' })
export const withoutValue = (op: string) => op === 'IS NULL' || op === 'IS NOT NULL'
const listOperator = (op: string) => op === 'IN' || op === 'NOT IN'

function items(value: string): (string | number | boolean | null)[] {
  if (value.trim().startsWith('[')) {
    const parsed: unknown = JSON.parse(value)
    if (
      !Array.isArray(parsed) ||
      !parsed.length ||
      parsed.some((item) => item !== null && !['string', 'number', 'boolean'].includes(typeof item))
    ) {
      throw Error('Enter a comma-separated list or a JSON array of values')
    }
    return parsed
  }
  const list = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (!list.length) throw Error('Enter at least one filter value')
  return list
}

export function visualWhere(engine: Engine, filters: TableFilter[], combine: 'AND' | 'OR') {
  const params: unknown[] = []
  const bind = (value: unknown) => marker(engine, params.push(value))
  const rules = filters
    .filter((rule) => rule.field)
    .map(({ field, op, value }) => {
      if (!(filterOperators as readonly string[]).includes(op)) throw Error('Invalid filter operator')
      const prefix = quote(engine, field) + ' ' + op
      if (withoutValue(op)) return prefix
      return listOperator(op)
        ? prefix + ' (' + items(value).map(bind).join(', ') + ')'
        : prefix + ' ' + bind(value)
    })
  return {
    clause: rules.length ? ' WHERE (' + rules.join(combine === 'OR' ? ' OR ' : ' AND ') + ')' : '',
    params,
  }
}
