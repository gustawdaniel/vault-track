import {it,expect,vi,afterEach} from 'vitest';
import {createHash,generateKeyPairSync,sign,createPublicKey} from 'node:crypto';
import {createClient} from '@libsql/client';
import Fastify from 'fastify';
import {registerWise} from './wise';
import {wiseKey} from './wise-key';

const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const productionKey=wiseKey;
const owner=(c:string)=>createHash('sha256').update(c.repeat(64)).digest('hex');
const headers=(c:string)=>({'x-sync-group-id':c.repeat(64)});
const token='only-for-this-test-1234';
const balance={id:10,currency:'EUR',totalWorth:{value:73.57,currency:'EUR'},investmentState:'INVESTED'};
const fixed={owner:owner('a'),profile:'7',balanceId:'10',accountId:'eur',token,currency:'EUR',fixed:true};
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.restoreAllMocks()});
it('isolates groups, rejects unverified hooks and keeps previous readings after failure',async()=>{
  expect(createPublicKey(productionKey).asymmetricKeyType).toBe('rsa');
  const app=Fastify(),db=createClient({url:'file::memory:'});
  const get=vi.fn(async()=>Response.json([balance]));
  vi.stubGlobal('fetch',get);
  await registerWise(app,db,[fixed],false);
  expect((await app.inject({url:'/balances',headers:headers('b')})).json().accounts).toEqual([]);
  expect((await app.inject({method:'POST',url:'/webhook',payload:{event_type:'balances#update'}})).statusCode).toBe(401);
  expect(get).not.toHaveBeenCalled();
  const response=await app.inject({url:'/balances',headers:headers('a')});
  expect(response.body).not.toContain(token);
  expect(response.json().accounts[0].history[0].worth).toBe(73.57);
  get.mockRejectedValueOnce(Error('offline'));
  expect((await app.inject({url:'/balances',headers:headers('a')})).json().accounts[0]).toMatchObject({stale:true,history:[{worth:73.57}]});
  await app.close();db.close();
});
it('encrypts tokens and supports two independent profiles in one currency',async()=>{
  const db=createClient({url:'file::memory:'}),app=Fastify();
  await db.executeMultiple('CREATE TABLE accounts(group_id TEXT,id TEXT,currency TEXT)');
  vi.stubEnv('WISE_STORAGE_KEY','51'.repeat(32));
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json([balance])));
  await registerWise(app,db,[],false);
  for(const id of ['one','two']){
    await db.execute({sql:'INSERT INTO accounts VALUES(?,?,?)',args:['b'.repeat(64),id,'EUR']});
    const payload={token,accountId:id,balanceId:'10',profile:id==='one'?'1':'2',currency:'EUR'};
    expect((await app.inject({method:'POST',url:'/connect',headers:headers('a'),payload})).statusCode).toBe(403);
    expect((await app.inject({method:'POST',url:'/connect',headers:headers('b'),payload})).statusCode).toBe(200);
  }
  expect(JSON.stringify((await db.execute('SELECT * FROM wise_links')).rows)).not.toContain(token);
  expect((await app.inject({url:'/balances',headers:headers('b')})).json().accounts).toHaveLength(2);
  await app.inject({method:'POST',url:'/disconnect',headers:headers('b'),payload:{accountId:'one'}});
  expect((await app.inject({url:'/balances',headers:headers('b')})).json().accounts).toHaveLength(1);
  await app.close();db.close();
});
it('checks the raw signed payload and deduplicates retries, fetching instead of trusting an event amount',async()=>{
  const db=createClient({url:'file::memory:'}),app=Fastify();
  const get=vi.fn(async()=>Response.json([balance]));
  vi.stubGlobal('fetch',get);
  await registerWise(app,db,[fixed],false,true,pair.publicKey.export({format:'pem',type:'spki'}).toString());
  const payload=JSON.stringify({event_type:'balances#update',data:{resource:{profile_id:7},balance_id:10,amount:1000}},null,2);
  const headers={'content-type':'application/json','x-signature-sha256':sign('RSA-SHA256',Buffer.from(payload),pair.privateKey).toString('base64')};
  const post=(body:string)=>app.inject({method:'POST',url:'/webhook',payload:body,headers});
  expect((await post(payload+' ')).statusCode).toBe(401);
  expect((await post(payload)).statusCode).toBe(200);
  expect((await post(payload)).statusCode).toBe(200);
  expect(get).toHaveBeenCalledTimes(1);
  const credit=JSON.stringify({event_type:'balances#credit',data:{resource:{profile_id:7}}});
  headers['x-signature-sha256']=sign('RSA-SHA256',Buffer.from(credit),pair.privateKey).toString('base64');
  expect((await post(credit)).statusCode).toBe(200);
  expect(get).toHaveBeenCalledTimes(2);
  expect((await db.execute('SELECT event FROM wise_last_hook ORDER BY event')).rows.map(r=>r.event)).toEqual(['balances#credit','balances#update']);
  expect((await db.execute('SELECT worth FROM wise_snapshots')).rows[0].worth).toBe(73.57);
  await app.close();db.close();
});

it('refreshes only the payment profile, including both currencies, once per signed event',async()=>{
  const db=createClient({url:'file::memory:'}),app=Fastify();
  const usd={...balance,id:11,currency:'USD',totalWorth:{currency:'USD',value:25}};
  const get=vi.fn(async()=>Response.json([balance,usd]));
  vi.stubGlobal('fetch',get);
  const links=[fixed,{...fixed,accountId:'usd',balanceId:'11',currency:'USD'},
    {...fixed,accountId:'unrelated',profile:'8'}];
  await registerWise(app,db,links,false,true,pair.publicKey.export({format:'pem',type:'spki'}).toString());
  const post=async(profile_id:number)=>{
    const payload=JSON.stringify({event_type:'transfers#state-change',data:{
      resource:{type:'transfer',id:111,profile_id,account_id:333},current_state:'outgoing_payment_sent'}});
    const headers={'content-type':'application/json','x-signature-sha256':sign('RSA-SHA256',Buffer.from(payload),pair.privateKey).toString('base64')};
    expect((await app.inject({method:'POST',url:'/webhook',headers,payload})).statusCode).toBe(200);
  };
  await post(99);
  expect(get).not.toHaveBeenCalled();
  await post(7);
  await post(7);
  expect(get).toHaveBeenCalledTimes(1);
  expect((await db.execute('SELECT accountId FROM wise_snapshots ORDER BY accountId')).rows.map(r=>r.accountId)).toEqual(['eur','usd']);
  await app.close();db.close();
});
