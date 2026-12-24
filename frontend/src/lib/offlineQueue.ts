import {openDB} from 'idb'
import {api} from './api'
// 先落盘再上传。断网和重试复用原编号，避免同一条记录重复入库/重复计费。
const db=openDB('know-anchor',1,{upgrade(store){store.createObjectStore('draft',{keyPath:'id'})}})
let flushing=false
export type Draft={id:string,cid:number,kind:string,text:string,file?:Blob,time:number,session:string,name?:string,mime?:string,contextEventId?:string}
export async function save(cid:number,kind:string,text:string,file?:Blob,time=Date.now(),meta?:{name?:string,mime?:string,contextEventId?:string}){
 const id=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
 const session=sessionStorage.getItem('session')||id
 sessionStorage.setItem('session',session)
 // 音频 Blob 与文件名/MIME、课程/会话元数据一并持久化，供离线补传复用同一 id。
 await (await db).put('draft',{id,cid,kind,text,file,time,session,name:meta?.name,mime:meta?.mime,contextEventId:meta?.contextEventId})
 return id
}
export async function list(){
 return (await (await db).getAll('draft')).sort((a,b)=>a.time-b.time)
}
export async function discard(id:string){await (await db).delete('draft',id)}
export async function flush(){
 if(flushing)return
 flushing=true
 try{
  for(const row of await list()){
   const {file,cid,name,mime,contextEventId,...rest}=row as Draft
   const event={...rest,...(contextEventId?{context_event_id:contextEventId}:{})}
   const body=new FormData()
   body.set('payload',JSON.stringify(event))
   if(file)body.set('file',file,name||'audio.webm')
   await api(cid+'/events',body) // 仅在 HTTP 200 时继续（非 2xx 会抛错）
   await discard(row.id)        // 确认 200 后才删除本地 Blob 草稿
  }
 }finally{flushing=false}
}
