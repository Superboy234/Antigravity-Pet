import {hookEvent,spool} from './hook-event';import {bridgeData} from './address';
export {hookEvent};
if(require.main===module){let bytes=0,text='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{bytes+=Buffer.byteLength(chunk);if(bytes<=1048576)text+=chunk;});process.stdin.on('end',()=>{try{if(bytes>1048576)throw Error();const e=hookEvent(JSON.parse(text),process.argv[2]);if(e)spool(bridgeData(),e);}catch{}finally{process.stdout.write(JSON.stringify({}));}});}
