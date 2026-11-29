import {request} from './bridge';
export async function send(cid:string,text:string){const r=await request('chat.send',{cid,text});if(r.status!=='confirmed')throw Error(r.status==='unknown'?'傳送結果不明；請到原對話確認，勿直接重送。':'傳送失敗；輸入文字已保留。');return r.id;}
