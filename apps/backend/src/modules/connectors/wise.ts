import {createHash,createCipheriv,createDecipheriv,randomBytes,verify} from 'node:crypto';
import type {Client} from '@libsql/client';
import type {FastifyInstance} from 'fastify';
import cron from 'node-cron';
import {z} from 'zod';
import {upsertConnectorAssert} from './service';
import {extractSyncGroupId} from '../../utils/syncGroup';
import {wiseKey} from './wise-key';

const hash=(id:string)=>createHash('sha256').update(id).digest('hex');
const digits=z.string().regex(/^\d+$/);
const link=z.object({profile:digits,balanceId:digits,accountId:z.string().min(1).max(200),currency:z.string().regex(/^[A-Z]{3}$/)});
type Link=z.infer<typeof link>&{owner:string;token:string;fixed:boolean};
export function wiseConfig(env:NodeJS.ProcessEnv):Link[]{
    if(!env.WISE_API_TOKEN)return [];
    const owner=z.string().regex(/^[0-9a-f]{64}$/).parse(env.WISE_GROUP_HASH);
    const accounts=JSON.parse(env.WISE_ACCOUNTS||'{}');
    return Object.entries(accounts).map(([currency,item])=>({
        ...link.parse({...item as object,currency,profile:env.WISE_PROFILE_ID}),
        owner,token:env.WISE_API_TOKEN!,fixed:true
    }));
}
const money=z.object({value:z.number().finite(),currency:z.string()});
const balance=z.object({id:z.number().int(),currency:z.string(),totalWorth:money,investmentState:z.string()});
export function wiseBalance(config:Link,body:unknown){
    const rows=z.array(balance).parse(body);
    const {accountId,currency,balanceId}=config;
    const matches=rows.filter(b=>String(b.id)===balanceId&&b.currency===currency&&b.totalWorth.currency===currency);
    if(matches.length!==1)throw Error('Wise account mapping mismatch');
    return {accountId,currency,worth:matches[0].totalWorth.value,state:matches[0].investmentState};
}
async function request(token:string,path:string){
    const res=await fetch('https://api.wise.com'+path,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!res.ok)throw Error('Wise unavailable');
    return res.json();
}
const balances=(token:string,profile:string)=>request(token,'/v4/profiles/'+profile+'/balances?types=STANDARD');
const day=(now:Date)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw'}).format(now);
const tokenInput=z.string().trim().min(12).max(512).regex(/^\S+$/);
const aad=(l:Omit<Link,'token'|'fixed'>)=>Buffer.from(JSON.stringify([l.owner,l.profile,l.balanceId,l.currency,l.accountId]));
function seal(key:Buffer,l:Link){
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(aad(l));
    return Buffer.concat([iv,cipher.update(l.token,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
}
function unseal(key:Buffer,l:Omit<Link,'token'|'fixed'>,value:string){
    const data=Buffer.from(value,'base64');
    const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
    cipher.setAAD(aad(l));
    cipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([cipher.update(data.subarray(12,-16)),cipher.final()]).toString('utf8');
}
export async function registerWise(app:FastifyInstance,db:Client,fixed:Link[],schedule=true,ledger=true,verificationKey:string=wiseKey){
    const secret=process.env.WISE_STORAGE_KEY;
    const key=secret&&/^[a-f0-9]{64}$/i.test(secret)?Buffer.from(secret,'hex'):null;
    await db.executeMultiple(`
        CREATE TABLE IF NOT EXISTS wise_links(owner TEXT,profile TEXT,balanceId TEXT,accountId TEXT,currency TEXT,secret TEXT,
            PRIMARY KEY(owner,accountId),UNIQUE(owner,profile,balanceId));
        CREATE TABLE IF NOT EXISTS wise_snapshots(owner TEXT,profile TEXT,balanceId TEXT,accountId TEXT,currency TEXT,
            day TEXT,observed INTEGER,worth REAL,state TEXT,PRIMARY KEY(owner,profile,balanceId,day));
        CREATE TABLE IF NOT EXISTS wise_last_hook(owner TEXT,profile TEXT,balanceId TEXT,event TEXT,received INTEGER,
            PRIMARY KEY(owner,profile,balanceId,event));
        CREATE TABLE IF NOT EXISTS wise_deliveries(id TEXT PRIMARY KEY,received INTEGER);`);
    async function links(owner?:string){
        const result=fixed.filter(l=>!owner||l.owner===owner);
        const rows=await db.execute({sql:'SELECT * FROM wise_links'+(owner?' WHERE owner=?':''),args:owner?[owner]:[]});
        for(const row of rows.rows){
            const l={...link.parse(row),owner:String(row.owner)};
            if(result.some(r=>r.owner===l.owner&&(r.accountId===l.accountId||r.balanceId===l.balanceId&&r.profile===l.profile)))continue;
            try{
                if(!key)throw Error();
                result.push({...l,token:unseal(key,l,String(row.secret)),fixed:false});
            }catch{app.log.warn('Wise connection key unavailable')}
        }
        return result;
    }
    const pending=new Map<string,Promise<unknown>>();
    async function capture(l:Link){
        const id=hash(l.owner+':'+l.profile+':'+l.token);
        if(!pending.has(id))pending.set(id,balances(l.token,l.profile).finally(()=>pending.delete(id)));
        const b=wiseBalance(l,await pending.get(id));
        const now=new Date();
        await db.execute({sql:`INSERT INTO wise_snapshots VALUES(?,?,?,?,?,?,?,?,?)
            ON CONFLICT(owner,profile,balanceId,day) DO UPDATE SET
            observed=excluded.observed,worth=excluded.worth,state=excluded.state,accountId=excluded.accountId
            WHERE excluded.observed>wise_snapshots.observed`,
            args:[l.owner,l.profile,l.balanceId,l.accountId,l.currency,day(now),now.getTime(),b.worth,b.state]});
    }
    async function history(l:Link){
        return (await db.execute({sql:`SELECT day,observed,worth,state FROM wise_snapshots
            WHERE owner=? AND profile=? AND balanceId=? AND accountId=? AND currency=? ORDER BY day DESC LIMIT 65`,
            args:[l.owner,l.profile,l.balanceId,l.accountId,l.currency]})).rows;
    }
    const ownerFor=(h:unknown)=>{
        const id=extractSyncGroupId(h);
        return id?hash(id):null;
    };
    app.get('/balances',async(req,reply)=>{
        reply.header('Cache-Control','no-store');
        const owner=ownerFor(req.headers['x-sync-group-id']);
        if(!owner)return reply.code(401).send({error:'Missing group'});
        const connections=await links(owner);
        const accounts=await Promise.all(connections.map(async l=>{
            let stale=false;
            try{await capture(l)}catch{stale=true}
            const hooks=await db.execute({sql:'SELECT event,received FROM wise_last_hook WHERE owner=? AND profile=? AND balanceId=? ORDER BY received DESC',args:[owner,l.profile,l.balanceId]});
            return {accountId:l.accountId,currency:l.currency,fixed:l.fixed,stale,hooks:hooks.rows,history:await history(l)};
        }));
        return {accounts,canConnect:!!key&&ledger};
    });
    if(key&&ledger){
        app.post('/discover',async(req,reply)=>{
            reply.header('Cache-Control','no-store');
            const group=extractSyncGroupId(req.headers['x-sync-group-id']);
            if(!group||!(await db.execute({sql:'SELECT 1 FROM accounts WHERE group_id=? LIMIT 1',args:[group]})).rows.length)
                return reply.code(403).send({error:'Unknown group'});
            const input=z.object({token:tokenInput}).safeParse(req.body);
            if(!input.success)return reply.code(400).send({error:'Invalid token'});
            try{
                const token=input.data.token;
                const profiles=z.array(z.object({id:z.number().int(),type:z.string()})).parse(await request(token,'/v2/profiles'));
                const options=[];
                for(const p of profiles){
                    const profile=String(p.id);
                    try{
                        for(const b of z.array(balance).parse(await balances(token,profile)))
                            options.push({profile,type:p.type,currency:b.currency,balanceId:String(b.id)});
                    }catch{continue}
                }
                return {options};
            }catch{return reply.code(400).send({error:'Wise unavailable'})}
        });
        app.post('/connect',async(req,reply)=>{
            const group=extractSyncGroupId(req.headers['x-sync-group-id']);
            const input=link.extend({token:tokenInput}).safeParse(req.body);
            if(!group||!input.success)return reply.code(400).send({error:'Invalid connection'});
            const l={...input.data,owner:hash(group),fixed:false};
            const match=await db.execute({sql:'SELECT 1 FROM accounts WHERE group_id=? AND id=? AND currency=?',args:[group,l.accountId,l.currency]});
            if(!match.rows.length)return reply.code(403).send({error:'Account mismatch'});
            if((await links(l.owner)).some(r=>r.accountId===l.accountId||r.profile===l.profile&&r.balanceId===l.balanceId))
                return reply.code(409).send({error:'Already linked'});
            try{
                wiseBalance(l,await balances(l.token,l.profile));
                await db.execute({sql:'INSERT INTO wise_links VALUES(?,?,?,?,?,?)',args:[l.owner,l.profile,l.balanceId,l.accountId,l.currency,seal(key,l)]});
                return {success:true};
            }catch{return reply.code(400).send({error:'Connection failed'})}
        });
        app.post('/disconnect',async(req,reply)=>{
            const owner=ownerFor(req.headers['x-sync-group-id']);
            const input=z.object({accountId:z.string()}).safeParse(req.body);
            if(!owner||!input.success)return reply.code(400).send({error:'Invalid connection'});
            const args=[owner,input.data.accountId];
            if(fixed.some(l=>l.owner===owner&&l.accountId===args[1]))return reply.code(409).send({error:'Managed by server'});
            await db.batch([{sql:'DELETE FROM wise_last_hook WHERE (owner,profile,balanceId) IN (SELECT owner,profile,balanceId FROM wise_links WHERE owner=? AND accountId=?)',args},
                ...['wise_links','wise_snapshots'].map(table=>({sql:'DELETE FROM '+table+' WHERE owner=? AND accountId=?',args}))],'write');
            return {success:true};
        });
    }
    // Preserve the exact bytes signed by Wise, only inside this encapsulated plugin.
    await app.register(async hook=>{
        hook.removeContentTypeParser('application/json');
        hook.addContentTypeParser('application/json',{parseAs:'buffer'},(_req,buf,done)=>done(null,buf));
        hook.post('/webhook',{bodyLimit:65536},async(req,reply)=>{
            const raw=req.body,sig=req.headers['x-signature-sha256'];
            if(!Buffer.isBuffer(raw)||typeof sig!=='string'||!verify('RSA-SHA256',raw,verificationKey,Buffer.from(sig,'base64')))
                return reply.code(401).send();
            if(req.headers['x-test-notification']==='true')return reply.code(200).send({ok:true});
            const event=JSON.parse(raw.toString('utf8'));
            const credit=event?.event_type==='balances#credit';
            const payment=event?.event_type==='transfers#state-change';
            if(!credit&&!payment&&event?.event_type!=='balances#update')return reply.code(200).send({ok:true});
            const profile=event.data?.resource?.profile_id??event.data?.profile_id;
            const balanceId=event.data?.balance_id;
            // Transfer resource IDs identify transfers, not the balance used to fund them.
            // Re-read only the mapped accounts for the signed event's profile.
            const matched=(await links()).filter(l=>l.profile===String(profile)&&
                (payment||(credit&&balanceId==null)||l.balanceId===String(balanceId)));
            const id=hash(raw.toString('utf8'));
            if(matched.length&&(await db.execute({sql:'INSERT OR IGNORE INTO wise_deliveries VALUES(?,?)',args:[id,Date.now()]})).rowsAffected){
                const results=await Promise.allSettled(matched.map(async l=>{
                    await capture(l);
                    await db.execute({sql:'INSERT OR REPLACE INTO wise_last_hook VALUES(?,?,?,?,?)',
                        args:[l.owner,l.profile,l.balanceId,event.event_type,Date.now()]});
                }));
                if(results.some(r=>r.status==='rejected')){
                    await db.execute({sql:'DELETE FROM wise_deliveries WHERE id=?',args:[id]});
                    return reply.code(503).send();
                }
            }
            return {ok:true};
        });
    });
    if(!schedule)return;
    const job=cron.schedule('59 23 * * *',async()=>{
        try{
            const results=await Promise.allSettled((await links()).map(capture));
            if(results.some(r=>r.status==='rejected'))app.log.warn('Wise daily observation unavailable');
            await db.execute({sql:'DELETE FROM wise_deliveries WHERE received<?',args:[Date.now()-30*86400000]});
        }catch{app.log.warn('Wise observation failed')}
    },{timezone:'Europe/Warsaw'});
    const reconcile=cron.schedule('5 0 * * *',async()=>{
        if(!ledger)return;
        try{
            for(const l of await links()){
                const groups=await db.execute({sql:'SELECT group_id FROM accounts WHERE id=? AND currency=?',args:[l.accountId,l.currency]});
                const group=groups.rows.map(r=>String(r.group_id)).find(g=>hash(g)===l.owner);
                if(!group)continue;
                for(const row of await history(l)){
                    const date=String(row.day);
                    if(date>=day(new Date())||new Date(Date.parse(date)+86400000).getUTCDate()!==1)continue;
                    const time=new Intl.DateTimeFormat('pl-PL',{timeZone:'Europe/Warsaw',hour:'2-digit',minute:'2-digit'}).format(Number(row.observed));
                    if(time!=='23:59')continue;
                    const existing=await db.execute({sql:'SELECT id FROM asserts WHERE group_id=? AND account_id=? AND date=?',args:[group,l.accountId,date]});
                    if(!existing.rows.length)await upsertConnectorAssert(db,group,'wise',{accountId:l.accountId,date,value:Number(row.worth)});
                }
            }
        }catch{app.log.warn('Wise monthly checkpoint unavailable')}
    },{timezone:'Europe/Warsaw'});
    app.addHook('onClose',async()=>{await job.destroy();await reconcile.destroy()});
}
