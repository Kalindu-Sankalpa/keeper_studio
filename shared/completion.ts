export interface CompletionTable {
  schema: string
  name: string
  columns: { name: string; type: string }[]
}
