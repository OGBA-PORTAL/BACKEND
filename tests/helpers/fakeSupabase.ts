/**
 * Minimal in-memory stand-in for the Supabase query builder, for unit/route tests.
 * Supports: select, insert, update, delete, eq, neq, in, ilike(exact, case-insensitive), is, gte/lte, order, limit,
 * single, maybeSingle, and count/head selects. Relations in select strings are ignored: seed rows with the nested
 * objects the code under test expects (e.g. an attempt row that already contains its `exams` object).
 */
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Filter = (row: Row) => boolean;
/** Resolves 'a.b' paths so filters on embedded relations (e.g. users.churchId) work against seeded nested rows. */
const get = (row: Row, col: string): unknown =>
    col.split('.').reduce<unknown>((v, k) => (v as Row | undefined)?.[k], row);

export class FakeDb {
    constructor(public tables: Record<string, Row[]> = {}) {}
    private seq = 0;

    from(table: string) {
        if (!this.tables[table]) this.tables[table] = [];
        return new Query(this, table);
    }
    /** Mirrors the Postgres function from migration 0003 (atomic per-church, per-year counter). */
    async rpc(name: string, args: Record<string, unknown>) {
        if (name === 'next_org_number') {
            const org = (this.tables.organisations ?? []).find((o) => o.id === args.p_org);
            if (!org) return { data: null, error: { code: 'P0002', message: 'Unknown organisation' } };
            const year = new Date().getFullYear();
            const counters = (this.tables.org_counters ??= []);
            let row = counters.find((c) => c.organisationId === org.id && c.year === year);
            if (!row) counters.push((row = { organisationId: org.id, year, last: 0 }));
            row.last += 1;
            return { data: `EXT/${org.code}/${year}/${String(row.last).padStart(4, '0')}`, error: null };
        }
        if (name === 'record_login_failure') {
            // Mirrors migration 0021
            const u = (this.tables.users ?? []).find((x) => x.id === args.p_user);
            if (!u) return { data: 0, error: null };
            const stale = !u.lastFailedAt || Date.now() - new Date(u.lastFailedAt).getTime() > 24 * 3600 * 1000;
            u.failedLoginCount = stale ? 1 : Number(u.failedLoginCount ?? 0) + 1;
            u.lastFailedAt = new Date().toISOString();
            return { data: u.failedLoginCount, error: null };
        }
        if (name === 'record_org_payout') {
            // Mirrors migration 0020: lock, recheck the balance, insert, and answer a repeated key with the first result.
            const rows = (this.tables.org_ledger ??= []);
            const mine = rows.filter((r) => r.organisationId === args.p_org);
            const balance = mine.reduce((s, r) => s + Number(r.amount), 0);
            const amount = Number(args.p_amount);
            if (!(amount > 0)) return { data: null, error: { message: 'PAYOUT_INVALID_AMOUNT' } };
            if (!(this.tables.organisations ?? []).some((o) => o.id === args.p_org))
                return { data: null, error: { message: 'ORG_NOT_FOUND' } };
            const dupe = args.p_key ? mine.find((r) => r.idempotencyKey === args.p_key) : undefined;
            if (dupe) return { data: [{ out_id: dupe.id, out_balance: balance, out_duplicate: true }], error: null };
            if (amount > balance) return { data: null, error: { message: `PAYOUT_EXCEEDS_BALANCE:${balance}` } };
            const id = `pay_${rows.length + 1}`;
            rows.push({
                id,
                organisationId: args.p_org,
                kind: 'PAYOUT',
                amount: -amount,
                reference: args.p_reference,
                note: args.p_note,
                createdBy: args.p_actor,
                createdAt: new Date().toISOString(),
                idempotencyKey: args.p_key ?? null,
            });
            return { data: [{ out_id: id, out_balance: balance - amount, out_duplicate: false }], error: null };
        }
        if (name !== 'next_ra_number')
            return { data: null, error: { code: 'PGRST202', message: `Unknown function ${name}` } };
        const church = (this.tables.churches ?? []).find((c) => c.id === args.p_church);
        if (!church) return { data: null, error: { code: 'P0002', message: 'Unknown church' } };
        const year = new Date().getFullYear();
        const prefix = `RA/OGBA/${church.code}/${year}/`;
        const counters = (this.tables.ra_counters ??= []);
        let row = counters.find((c) => c.churchId === church.id && c.year === year);
        if (!row) {
            const seed = (this.tables.users ?? [])
                .filter((u) => String(u.raNumber ?? '').startsWith(prefix) && /\/\d+$/.test(u.raNumber))
                .reduce((m, u) => Math.max(m, parseInt(u.raNumber.split('/').pop(), 10)), 0);
            row = { churchId: church.id, year, last: seed };
            counters.push(row);
        }
        row.last += 1;
        return { data: prefix + String(row.last).padStart(4, '0'), error: null };
    }
    nextId() {
        return `id-${++this.seq}`;
    }
}

class Query implements PromiseLike<{ data: unknown; error: unknown; count?: number | null }> {
    private filters: Filter[] = [];
    private action: 'select' | 'insert' | 'update' | 'delete' = 'select';
    private payload: Row | Row[] | null = null;
    private orderBy: { col: string; asc: boolean } | null = null;
    private max: number | null = null;
    private offset = 0;
    private mode: 'many' | 'single' | 'maybe' = 'many';
    private head = false;
    private wantCount = false;

    constructor(
        private db: FakeDb,
        private table: string,
    ) {}

    select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (this.action === 'select') this.action = 'select';
        this.wantCount = !!opts?.count;
        this.head = !!opts?.head;
        return this;
    }
    insert(rows: Row | Row[]) {
        this.action = 'insert';
        this.payload = rows;
        return this;
    }
    update(patch: Row) {
        this.action = 'update';
        this.payload = patch;
        return this;
    }
    delete() {
        this.action = 'delete';
        return this;
    }
    eq(col: string, val: unknown) {
        this.filters.push((r) => get(r, col) === val);
        return this;
    }
    neq(col: string, val: unknown) {
        this.filters.push((r) => get(r, col) !== val);
        return this;
    }
    in(col: string, vals: unknown[]) {
        this.filters.push((r) => vals.includes(get(r, col)));
        return this;
    }
    is(col: string, val: unknown) {
        this.filters.push((r) => (get(r, col) ?? null) === val);
        return this;
    }
    ilike(col: string, pattern: string) {
        const re = new RegExp('^' + pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');
        this.filters.push((r) => re.test(String(get(r, col) ?? '')));
        return this;
    }
    gte(col: string, val: number | string) {
        this.filters.push((r) => (get(r, col) as number | string) >= val);
        return this;
    }
    lte(col: string, val: number | string) {
        this.filters.push((r) => (get(r, col) as number | string) <= val);
        return this;
    }
    /** Supports `col.ilike.%text%` terms joined by commas (what buildSearchFilter produces). */
    or(expr: string) {
        const terms = expr.split(',').map((t) => {
            const [col, op, ...rest] = t.split('.');
            return { col, op, pattern: rest.join('.') };
        });
        this.filters.push((r) =>
            terms.some(({ col, pattern }) =>
                new RegExp(pattern.replace(/%/g, '.*'), 'i').test(String(get(r, col) ?? '')),
            ),
        );
        return this;
    }
    range(from: number, to: number) {
        this.offset = from;
        this.max = to - from + 1;
        return this;
    }
    order(col: string, opts?: { ascending?: boolean }) {
        this.orderBy = { col, asc: opts?.ascending !== false };
        return this;
    }
    limit(n: number) {
        this.max = n;
        return this;
    }
    single() {
        this.mode = 'single';
        return this;
    }
    maybeSingle() {
        this.mode = 'maybe';
        return this;
    }

    private run(): { data: unknown; error: unknown; count?: number | null } {
        const rows = this.db.tables[this.table];
        const matches = () => rows.filter((r) => this.filters.every((f) => f(r)));
        let result: Row[] = [];

        if (this.action === 'insert') {
            const items = Array.isArray(this.payload) ? this.payload : [this.payload as Row];
            result = items.map((i) => ({ id: this.db.nextId(), ...i }));
            rows.push(...result);
        } else if (this.action === 'update') {
            result = matches();
            result.forEach((r) => Object.assign(r, this.payload));
        } else if (this.action === 'delete') {
            result = matches();
            this.db.tables[this.table] = rows.filter((r) => !result.includes(r));
        } else {
            result = matches();
            if (this.orderBy) {
                const { col, asc } = this.orderBy;
                result = [...result].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1));
            }
        }
        const count = result.length;
        if (this.max !== null) result = result.slice(this.offset, this.offset + this.max);
        if (this.head) return { data: null, error: null, count };

        const out = (v: unknown) => ({ data: v, error: null, count: this.wantCount ? count : null });
        if (this.mode === 'many') return out(result.map((r) => ({ ...r })));
        if (result.length === 0) {
            return this.mode === 'single'
                ? { data: null, error: { code: 'PGRST116', message: 'The result contains 0 rows' } }
                : out(null);
        }
        return out({ ...result[0] });
    }

    then<T1, T2>(
        onfulfilled?: ((v: { data: unknown; error: unknown; count?: number | null }) => T1 | PromiseLike<T1>) | null,
        onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
    ) {
        return Promise.resolve(this.run()).then(onfulfilled, onrejected);
    }
}

export const createFakeSupabase = (tables: Record<string, Row[]> = {}) => new FakeDb(tables);
