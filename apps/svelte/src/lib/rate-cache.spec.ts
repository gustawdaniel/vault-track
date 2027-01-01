import 'fake-indexeddb/auto';
import {expect,it} from 'vitest';
import {mergeQuotes,parseQuotes,rateStatus,readQuotes,saveQuotes} from './rate-cache';
const at=Date.parse('2026-04-04T10:00Z');
const batch=parseQuotes({base:'USD',date:'2026-04-04',rates:{BTC:0.00002,PLN:4}},at);
it('retains individual quotes across database reopen, invalid and partial refreshes',async()=>{
  await saveQuotes(batch);
  const next=parseQuotes({base:'USD',date:'2026-04-05',rates:{PLN:3.9,BTC:0,EUR:-2}},at+86400000);
  await saveQuotes(next);
  await saveQuotes(batch);
  expect(await readQuotes()).toEqual({BTC:batch.BTC,PLN:next.PLN});
});
it('rejects invalid bases, future dates and empty batches',()=>{
  for(const patch of [{date:'2026-04-06'},{base:'PLN'},{rates:{USD:1,PLN:NaN}}])
    expect(()=>parseQuotes({base:'USD',date:'2026-04-04',rates:{EUR:1},...patch},at)).toThrow();
  expect(mergeQuotes(batch,{},at)).toEqual(batch);
});
it('flags the oldest rate in use even when a different currency refreshed',()=>{
  const status=rateStatus(batch,['USD','BTC','EUR'],at+2*86400000);
  expect(status.stale).toBe(true);
  expect(status.missing).toEqual(['EUR']);
  expect(rateStatus(batch,['USD'],at+2*86400000).stale).toBe(false);
});

it('uses historical quotes before cached quotes and never invents a 1:1 conversion',async()=>{
  const {convertAtMonth}=await import('./analytics');
  const current={EUR:0.8,PLN:4};
  expect(convertAtMonth(10,'EUR','PLN','2025-01',{'2024-12':{EUR:1,PLN:4}},current)).toBe(40);
  expect(convertAtMonth(10,'EUR','PLN','2025-01',undefined,current)).toBe(50);
  expect(convertAtMonth(10,'BTC','PLN','2025-01',undefined,current)).toBeNaN();
});
