import type { MysqlServerResult, MysqlServerSection } from '../shared/mysqlTools'
import type { Database } from './database'

const queries: Record<MysqlServerSection, string> = {
  overview: `SHOW GLOBAL STATUS WHERE Variable_name IN
    ('Uptime','Threads_connected','Threads_running','Max_used_connections','Slow_queries',
    'Questions','Bytes_received','Bytes_sent')`,
  sessions: 'SHOW FULL PROCESSLIST',
  variables: 'SHOW GLOBAL VARIABLES',
  statements: `SELECT SCHEMA_NAME AS \`Schema\`, LEFT(DIGEST_TEXT, 2000) AS Statement,
    COUNT_STAR AS Executions, ROUND(SUM_TIMER_WAIT / 1000000000000, 3) AS \`Total seconds\`,
    ROUND(AVG_TIMER_WAIT / 1000000000, 3) AS \`Average ms\`,
    SUM_ROWS_EXAMINED AS \`Rows examined\`, SUM_ROWS_SENT AS \`Rows sent\`
    FROM performance_schema.events_statements_summary_by_digest
    WHERE DIGEST IS NOT NULL
    ORDER BY SUM_TIMER_WAIT DESC LIMIT 50`,
}

export async function mysqlServer(db: Database, section: MysqlServerSection): Promise<MysqlServerResult> {
  if (db.engine !== 'mysql') throw Error('Connect to MySQL first')
  if (!Object.hasOwn(queries, section)) throw Error('Unknown MySQL server view')
  const result = await db.exec(queries[section], [], section === 'sessions' ? 200 : 2000)
  if (section === 'sessions') {
    for (const session of result.rows)
      if (typeof session.Info === 'string' && session.Info.length > 4000)
        session.Info = session.Info.slice(0, 4000) + '…'
  }
  return { result, capturedAt: Date.now() }
}
