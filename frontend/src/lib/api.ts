import {apiUrl} from './platform'

export type Course={id:number,name:string}
export type TreeNode={title:string,page:number}
export type Memory={id:number,chapter:string,phrase:string,term:string,active:number,hit_count:number,context_hint:string,revoked_at:string|null}
export type Hit={chapter:string,page:number,quote:string,concept?:string,bbox:number[],hits:string[],score_breakdown?:Record<string,number|null>}
export type BackfillUpdate={old_status:string,new_status:string,reason:string,new_concept?:string,backfill?:string}
export type Result={
 status:'confirmed'|'pending'|'unmatched'
 relation:string
 reason:string
 sources:string[]
 mode:string
 candidates:Hit[]
 confidence_level?:string
 reranked?:boolean
 backfill_update?:BackfillUpdate|null
}
export type Entry={
 id:string
 time:number
 kind:string
 text:string
 media:string
 result?:Result
 revision:number
 session:string
 state?:string
}
export type State={events:Entry[],chapters:string[],aliases:Memory[],tree:TreeNode[]}
export type Props={
 cid:number
 name:string
 state:State
 refresh:()=>Promise<void>
 send:(kind:string,text:string,file?:Blob,time?:number)=>Promise<void>
 queue:Entry[]
 busy:string
 paused:boolean
 pause:(value:boolean)=>void
 online:boolean
 toast:(message:string)=>void
 asr?:boolean
 transcribing:boolean
 sendAudio:(file:Blob)=>Promise<void>
}

export const labels:Record<Result['status'],string>={confirmed:'已确认',pending:'待确认',unmatched:'暂无对应'}
export function concept(row?:Entry):string{return row?.result?.candidates?.[0]?.concept||''}
export const clock=(time:number)=>new Date(time).toLocaleTimeString('zh-CN',{hour12:false})

// 原生环境使用配置的服务器地址，桌面浏览器保持相对路径；支持 FormData 与 JSON 两种请求体。
export async function api(path:string,body?:FormData|Record<string,unknown>,method=body?'POST':'GET'){
 let payload:BodyInit|undefined
 let headers:Record<string,string>|undefined
 if(body instanceof FormData) payload=body
 else if(body){payload=JSON.stringify(body);headers={'Content-Type':'application/json'}}
 const res=await fetch(apiUrl('/api/'+path),{method,body:payload,headers})
 if(!res.ok){
  let message='请求失败'
  try{message=(await res.json()).detail||message}catch{/* ignore */}
  throw new Error(message)
 }
 return res.json()
}
