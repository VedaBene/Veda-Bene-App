type Row = Record<string, unknown>

type QueryFilter =
  | { kind: 'eq'; column: string; value: unknown }
  | { kind: 'gte'; column: string; value: unknown }
  | { kind: 'gt'; column: string; value: unknown }
  | { kind: 'lte'; column: string; value: unknown }
  | { kind: 'lt'; column: string; value: unknown }
  | { kind: 'in'; column: string; values: unknown[] }
  | { kind: 'is' | 'not.is'; column: string; value: null }
  | { kind: 'and' | 'or'; clauses: QueryFilter[] }

export type SupabaseSelectCall = {
  table: string
  columns: string
  options?: unknown
}

export class FakeSupabase {
  readonly selectCalls: SupabaseSelectCall[] = []
  readonly selectErrors = new Map<number, Error>()
  readonly updates: { table: string; values: Row; filters: QueryFilter[] }[] = []
  readonly rpcCalls: { fn: string; args?: Record<string, unknown> }[] = []

  constructor(private readonly tableData: Record<string, Row[]>) {}

  rows(table: string): Row[] {
    return this.tableData[table] ?? []
  }

  from(table: string): FakeQuery {
    return new FakeQuery(this, table, this.tableData[table] ?? [])
  }

  async rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: unknown }> {
    this.rpcCalls.push({ fn, args })
    return { data: null, error: null }
  }
}

type FakeQueryResult = { data: Row[] | Row | null; count: number | null; error: Error | null }

export class FakeQuery implements PromiseLike<FakeQueryResult> {
  private filters: QueryFilter[] = []
  private orderBy: { column: string; ascending: boolean } | null = null
  private rangeBounds: { from: number; to: number } | null = null
  private singleResult = false
  private updatedValues: Row | null = null
  private selectError: Error | null = null

  constructor(
    private readonly client: FakeSupabase,
    private readonly table: string,
    private readonly rows: Row[],
  ) {}

  select(columns: string, options?: unknown): this {
    this.selectError = this.client.selectErrors.get(this.client.selectCalls.length) ?? null
    this.client.selectCalls.push({ table: this.table, columns, options })
    return this
  }

  update(values: Row): this {
    this.updatedValues = values
    return this
  }

  eq(column: string, value: unknown): this {
    this.filters.push({ kind: 'eq', column, value })
    return this
  }

  gte(column: string, value: unknown): this {
    this.filters.push({ kind: 'gte', column, value })
    return this
  }

  gt(column: string, value: unknown): this {
    this.filters.push({ kind: 'gt', column, value })
    return this
  }

  lte(column: string, value: unknown): this {
    this.filters.push({ kind: 'lte', column, value })
    return this
  }

  lt(column: string, value: unknown): this {
    this.filters.push({ kind: 'lt', column, value })
    return this
  }

  in(column: string, values: unknown[]): this {
    this.filters.push({ kind: 'in', column, values })
    return this
  }

  or(expression: string): this {
    this.filters.push({ kind: 'or', clauses: splitClauses(expression).map(parseClause) })
    return this
  }

  ilike(): this {
    return this
  }

  order(column: string, options?: { ascending?: boolean }): this {
    this.orderBy = { column, ascending: options?.ascending ?? true }
    return this
  }

  range(from: number, to: number): this {
    this.rangeBounds = { from, to }
    return this
  }

  single(): this {
    this.singleResult = true
    return this
  }

  maybeSingle(): this {
    this.singleResult = true
    return this
  }

  then<TResult1 = FakeQueryResult, TResult2 = never>(
    onfulfilled?: ((value: FakeQueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected)
  }

  private execute(): FakeQueryResult {
    if (this.selectError) {
      return { data: null, count: null, error: this.selectError }
    }
    if (this.updatedValues) {
      this.client.updates.push({ table: this.table, values: this.updatedValues, filters: this.filters })
      return { data: null, count: null, error: null }
    }

    let data = this.rows.filter(row => this.filters.every(filter => matchesFilter(row, filter)))
    const count = data.length

    if (this.orderBy) {
      const { column, ascending } = this.orderBy
      data = [...data].sort((left, right) => compareValues(left[column], right[column], ascending))
    }

    if (this.rangeBounds) {
      data = data.slice(this.rangeBounds.from, this.rangeBounds.to + 1)
    }

    return {
      data: this.singleResult ? (data[0] ?? null) : data,
      count,
      error: null,
    }
  }
}

function matchesFilter(row: Row, filter: QueryFilter): boolean {
  switch (filter.kind) {
    case 'eq':
      return valuesAtPath(row, filter.column.split('.')).some(value => value === filter.value)
    case 'gte':
      return row[filter.column] != null && String(row[filter.column]) >= String(filter.value)
    case 'gt':
      return row[filter.column] != null && String(row[filter.column]) > String(filter.value)
    case 'lte':
      return row[filter.column] != null && String(row[filter.column]) <= String(filter.value)
    case 'lt':
      return row[filter.column] != null && String(row[filter.column]) < String(filter.value)
    case 'in':
      return filter.values.includes(row[filter.column])
    case 'is':
      return row[filter.column] == null
    case 'not.is':
      return row[filter.column] != null
    case 'and':
      return filter.clauses.every(clause => matchesFilter(row, clause))
    case 'or':
      return filter.clauses.some(clause => matchesFilter(row, clause))
  }
}

function splitClauses(expression: string): string[] {
  const clauses = []
  let start = 0
  let depth = 0
  for (let index = 0; index < expression.length; index++) {
    const character = expression[index]
    if (character === '(') depth++
    if (character === ')') depth--
    if (character === ',' && depth === 0) {
      clauses.push(expression.slice(start, index))
      start = index + 1
    }
  }
  return [...clauses, expression.slice(start)]
}

function parseClause(clause: string): QueryFilter {
  const nested = /^(and|or)\((.*)\)$/.exec(clause)
  if (nested) return { kind: nested[1] === 'and' ? 'and' : 'or', clauses: splitClauses(nested[2]).map(parseClause) }
  const comparison = /^([^.]+)\.(eq|gte|gt|lte|lt|in|not\.is|is)\.(.*)$/.exec(clause)
  if (!comparison) throw new Error(`Unsupported fake Supabase filter: ${clause}`)
  const [, column, operator, value] = comparison
  switch (operator) {
    case 'in':
      return { kind: operator, column, values: value.slice(1, -1).split(',') }
    case 'is':
    case 'not.is':
      if (value !== 'null') throw new Error(`Unsupported fake Supabase filter: ${clause}`)
      return { kind: operator, column, value: null }
    case 'eq':
    case 'gte':
    case 'gt':
    case 'lte':
    case 'lt':
      return { kind: operator, column, value }
    default:
      throw new Error(`Unsupported fake Supabase filter: ${clause}`)
  }
}

function valuesAtPath(value: unknown, path: string[]): unknown[] {
  if (path.length === 0) return [value]
  if (Array.isArray(value)) return value.flatMap(item => valuesAtPath(item, path))
  if (!value || typeof value !== 'object') return []
  return valuesAtPath((value as Row)[path[0]], path.slice(1))
}

function compareValues(left: unknown, right: unknown, ascending: boolean): number {
  const result = String(left ?? '').localeCompare(String(right ?? ''))
  return ascending ? result : -result
}
