import 'dotenv/config';
import Fastify from 'fastify';
import {createClient} from '@libsql/client';
import {registerWise,wiseConfig} from '../modules/connectors/wise';

async function main(){
    const config=wiseConfig(process.env);
    if(!config.length)throw Error('Missing Wise configuration');
    const app=Fastify();
    const db=createClient({url:'file:wise-local.sqlite'});
    await app.register(async api=>registerWise(api,db,config,true,false),{prefix:'/api/connectors/wise'});
    await app.listen({host:'127.0.0.1',port:4511});
}
void main();
