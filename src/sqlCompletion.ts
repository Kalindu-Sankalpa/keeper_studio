import { syntaxTree } from '@codemirror/language'
import { schemaCompletionSource, type SQLDialect, type SQLNamespace } from '@codemirror/lang-sql'
import type { Completion, CompletionContext, CompletionSource } from '@codemirror/autocomplete'
import type { SyntaxNode } from '@lezer/common'
import type { CompletionTable } from '../shared/completion'
import type { Engine } from '../shared/types'
import { quote } from '../shared/sql'

const namesAfter = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE', 'TABLE', 'REFERENCES', 'DESCRIBE', 'DESC'])
const queryReferences = new Set(['FROM', 'JOIN', 'UPDATE', 'INTO'])
const ignored = new Set(['String', 'BlockComment', 'LineComment'])

function identifierPath(context: CompletionContext, node: SyntaxNode): string[] {
  const text = context.state.sliceDoc(node.from, node.to)
  const pieces = text.match(/"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^.\s]+/g) || []
  return pieces.map((piece) => {
    const opening = piece[0]
    const closing = opening === '[' ? ']' : opening
    return ['"', '`', '['].includes(opening) && piece.endsWith(closing)
      ? piece.slice(1, -1).replaceAll(closing + closing, closing)
      : piece
  })
}

export function keeperCompletion(
  engine: Engine,
  dialect: SQLDialect,
  tables: CompletionTable[],
  databases: string[],
  defaultSchema: string,
): CompletionSource {
  const keywords = new Set((dialect.spec.keywords || '').toLowerCase().split(/\s+/))
  const key = (label: string) => label.replaceAll('.', '\\.')
  function name(label: string, type: string, detail: string, boost = 0): Completion {
    const simple = (engine === 'postgres' ? /^[a-z_][a-z_0-9]*$/ : /^[a-z_][a-z_0-9]*$/i).test(label)
    return {
      label,
      type,
      detail,
      boost,
      apply: simple && !keywords.has(label.toLowerCase()) ? label : quote(engine, label),
    }
  }
  const schemas = new Map<string, Record<string, SQLNamespace>>()
  const defaults = tables.filter((table) => table.schema === defaultSchema)
  const index = new Map(tables.map((table) => [JSON.stringify([table.schema, table.name]), table]))
  const databaseChoices = [...new Set([...databases, ...tables.map((table) => table.schema)])].map((label) =>
    name(label, 'namespace', 'database', 15),
  )

  for (const table of tables) {
    if (!schemas.has(table.schema)) schemas.set(table.schema, Object.create(null))
    schemas.get(table.schema)![key(table.name)] = {
      self: name(table.name, 'class', table.schema, 4),
      children: table.columns.map((column) => name(column.name, 'property', column.type, 12)),
    }
  }
  const namespace = Object.fromEntries(
    [...schemas].map(([schema, children]) => [
      key(schema),
      { self: name(schema, 'namespace', 'schema'), children },
    ]),
  )
  const namespaceSource = schemaCompletionSource({
    schema: namespace,
    dialect,
    defaultSchema: key(defaultSchema),
  })
  const topLevel = defaults.map((table) => name(table.name, 'class', table.schema, 6))
  const namespaces = [...schemas.keys()].map((schema) => name(schema, 'namespace', 'schema', 4))

  return (context) => {
    const cursor = syntaxTree(context.state).resolveInner(context.pos, -1)
    if (ignored.has(cursor.name)) return null
    const word = context.matchBefore(/[\p{L}\p{N}_$]+/u)
    const from = word?.from ?? context.pos
    const before = context.state.sliceDoc(Math.max(0, from - 180), from)
    if (/\.\s*$/.test(before) || cursor.name === 'QuotedIdentifier') return namespaceSource(context)

    const mysqlDbContext = engine === 'mysql' && /\b(?:USE|SHOW\s+TABLES\s+(?:FROM|IN))\s+$/i.test(before)
    const dbContext = mysqlDbContext || /\b(?:DATABASE|SCHEMA)\s+$/i.test(before)
    if (dbContext) return { from, options: databaseChoices, validFor: /^[\p{L}\p{N}_$]*$/u }

    const last = before
      .trimEnd()
      .match(/([a-z]+)$/i)?.[1]
      .toUpperCase()
    if (last && namesAfter.has(last))
      return { from, options: [...topLevel, ...namespaces], validFor: /^[\p{L}\p{N}_$]*$/u }

    const referenced = new Set<CompletionTable>()
    let statement: SyntaxNode | null = cursor
    while (statement && statement.name !== 'Statement') statement = statement.parent
    for (let token = statement?.firstChild; token; token = token.nextSibling) {
      if (
        token.name !== 'Keyword' ||
        !queryReferences.has(context.state.sliceDoc(token.from, token.to).toUpperCase())
      )
        continue
      let source = token.nextSibling
      while (source && ignored.has(source.name)) source = source.nextSibling
      if (!source || !['Identifier', 'CompositeIdentifier', 'QuotedIdentifier'].includes(source.name))
        continue
      const path = identifierPath(context, source)
      const table = index.get(JSON.stringify([path.length > 1 ? path[0] : defaultSchema, path.at(-1)]))
      if (table) referenced.add(table)
    }
    const fallback = namespaceSource(context)
    if (fallback instanceof Promise) return fallback
    if (!referenced.size || (!word && !context.explicit)) return fallback
    const choices = new Map<string, Completion>()
    for (const table of referenced)
      for (const column of table.columns) {
        choices.set(column.name, name(column.name, 'property', table.name + ' · ' + column.type, 12))
      }
    for (const option of fallback?.options || [])
      if (!choices.has(option.label)) choices.set(option.label, option)
    return { from, options: [...choices.values()], validFor: /^[\p{L}\p{N}_$]*$/u }
  }
}
