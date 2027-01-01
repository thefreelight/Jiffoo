import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { test, expect, vi } from 'vitest';
import { tryNativeCrosspilotBridge } from './crosspilot-bridge';

const identity = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({ authenticateNativeUser: identity, authenticateNativeAdmin: vi.fn() }));

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE native_users(id TEXT PRIMARY KEY); INSERT INTO native_users VALUES ('A'),('B'); CREATE TABLE runtime_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
  db.exec(readFileSync(new URL('../migrations/0101_crosspilot_accounts.sql',import.meta.url),'utf8'));
  const env = { DB: {
    prepare: (sql:string) => ({bind: (...args:string[]) => ({
      all: () => ({results:db.prepare(sql).all(...args)}),
      run: () => db.prepare(sql).run(...args)
    })}),
    batch: (rows:{run:()=>unknown}[])=>rows.map(r=>r.run())
  }} as unknown as Parameters<typeof tryNativeCrosspilotBridge>[1];
  return async (id:string|null, orders?:unknown[], headers={}, offset=0) => {
    identity.mockResolvedValue(id ? {id} : null);
    const body = orders ? JSON.stringify({orders}) : undefined;
    const response = await tryNativeCrosspilotBridge(new Request('https://shop.example/api/v1/plugins/crosspilot/account/orders?offset='+offset,
      {method:body?'POST':'GET',body,headers:{authorization:'Bearer fixture','content-type':'application/json','content-length':String(body?.length??0),...headers}}),env);
    return {status:response!.status,data:await response!.json()};
  };
}
const sample = {store:'t1',order:'001',amount:3,currency:'CNY',importedAt:'2027-01-01',status:'paid',items:[{title:'test',image:'https://example.com/a',phone:'omit'}]};
test('same external references are private and updates idempotent',async()=>{
  const call=fixture();
  await call('A',[sample]);
  await call('A',[{...sample,amount:4,owner_id:'B'}]);
  expect((await call('B')).data.orders).toEqual([]);
  await call('B',[sample]);
  const a=(await call('A')).data.orders;
  expect(a).toHaveLength(1);
  expect(a[0].amount).toBe(4);
  expect(a[0].items[0].image).toBe('');
  expect(JSON.stringify(a)).not.toContain('omit');
  expect((await call('B')).data.orders[0].amount).toBe(3);
});
test('no anonymous reads, cookie writes or partial invalid batches',async()=>{
  const call=fixture();
  expect((await call(null)).status).toBe(401);
  expect((await call('A',[sample],{cookie:'auth_token=fixture'})).status).toBe(403);
  expect((await call('A',[sample,{}])).status).toBe(400);
  expect((await call('A')).data.orders).toEqual([]);
});
test('pagination does not cross owners',async()=>{
  const call=fixture();
  await call('A',Array.from({length:50},(_,i)=>({...sample,sub:String(i)})));
  await call('A',[sample]);
  await call('B',[sample]);
  expect((await call('A')).data.more).toBe(true);
  expect((await call('A',undefined,{},50)).data.orders).toHaveLength(1);
});
