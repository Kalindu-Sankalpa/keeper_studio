export function databaseName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name.trim() || /[\x00\r\n]/.test(name))
    throw Error('Enter a database name')
}

export function mongoDatabaseName(name: unknown): asserts name is string {
  databaseName(name)
  if (/[\s./\\*"<>:|?$]/.test(name)) throw Error('Enter a valid MongoDB database name')
}
