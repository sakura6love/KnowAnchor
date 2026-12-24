import {apiUrl} from './platform'

export type Course={id:number,name:string}
export type TreeNode={title:string,page:number}
export type Memory={id:number,chapter:string,phrase:string,term:string,active:number,hit_count:number,context_hint:string,revoked_at:string|null}
export type Hit={chapter:string,page:number,quote:string,concept?:string,bbox:number[],hits:string[],score_breakdown?:Record<string,number|null>}
export type BackfillUpdate={old_status:string,new_status:string,reason:string,new_concept?:string,backfill?:string}
export type LiveTerm={en:string,zh?:string,source?:string}
export type LiveInfo={
 academic_translation?:string
 literal_translation?:string
 key_terms?:LiveTerm[]
 backfilled?:boolean
 error?:string|null
}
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
 confusable_concepts?:string[]
 doc_role?:string
 source_label?:string
 live?:LiveInfo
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
export type ConnState='checking'|'online'|'offline'|'unconfigured'
export type Props={
 cid:number
 name:string
 state:State
 refresh:()=>Promise<void>
 send:(kind:string,text:string,file?:Blob,time?:number,contextEventId?:string)=>Promise<void>
 queue:Entry[]
 busy:string
 paused:boolean
 pause:(value:boolean)=>void
 online:boolean
 toast:(message:string)=>void
 asr?:boolean
 transcribing:boolean
 sendAudio:(file:Blob)=>Promise<void>
 conn?:ConnState
 page?:number
 recheck?:()=>Promise<{ok:boolean;mode?:string;error?:string}>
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
 const type=res.headers.get('content-type')||''
 if(!res.ok){
  let message='请求失败（HTTP '+res.status+'）'
  if(type.includes('application/json')){try{message=(await res.json()).detail||message}catch{/* ignore */}}
  else message='服务器地址不正确或后端未返回 JSON（HTTP '+res.status+'）'
  throw new Error(message)
 }
 if(!type.includes('application/json')){
  throw new Error('服务器地址不正确或后端未返回 JSON（HTTP '+res.status+'）')
 }
 return res.json()
}

// —— v2.0 后端新 API ——
export type DocumentRow={id:number,filename:string,file_type:string,doc_role:string,page_count:number,is_scanned:number,status:string}
export type Job={id:number,stage:string,progress_pct:number,status:string,error:string}
export type GraphNode={id:number,canonical_name:string,mention_count:number,confirmed_count:number,confused_count:number,page_or_slide:string,source:string}
export type GraphEdge={id:number,source_node_id:number,target_node_id:number,edge_type:'prerequisite'|'part_of'|'related'|'contrast',weight:number}
export type GraphPayload={nodes:GraphNode[],edges:GraphEdge[],source:string,stats?:Record<string,number>}
export type CompareResult={cached:boolean,text:string,doc_fingerprint:string,naive_translate:any,static_rag:any,knowanchor_full:any}
export type SessionRow={id:number,title:string,status:string,started_at:string,ended_at:string|null}
export type ConfusionRow={id:number,session_id:number,utterance_id:string,created_at:string,context_snapshot_json:string,board_media:string,audio_media:string,resolved_by_backfill:number,mastered:number,note:string}
export type Evaluation={available:boolean,split?:string,note?:string,variants?:Record<string,Record<string,number|null>>}

export const uploadDocument=(cid:number,file:File,docRole:string)=>{const data=new FormData();data.set('file',file);data.set('doc_role',docRole);return api('courses/'+cid+'/documents',data)}
export const getJob=(id:number)=>api('jobs/'+id) as Promise<Job>
export const getDocuments=(cid:number)=>api('courses/'+cid+'/documents') as Promise<{documents:DocumentRow[]}>
export const getGraph=(cid:number)=>api('courses/'+cid+'/graph') as Promise<GraphPayload>
export const compareSentence=(cid:number,payload:Record<string,unknown>)=>api('courses/'+cid+'/compare',payload) as Promise<CompareResult>
export const getSessions=(cid:number)=>api('courses/'+cid+'/sessions') as Promise<{sessions:SessionRow[]}>
export const createSession=(cid:number,title:string)=>api('courses/'+cid+'/sessions',{title})
export const endSession=(sid:number)=>api('sessions/'+sid+'/end',{},'POST')
export const getConfusions=(cid:number)=>api('courses/'+cid+'/confusions') as Promise<{confusions:ConfusionRow[]}>
export const patchConfusion=(id:number,body:Record<string,unknown>)=>api('confusions/'+id,body,'PATCH') as Promise<ConfusionRow>
export const getEvaluation=()=>api('evaluation/latest') as Promise<Evaluation>
export const deleteEvent=(cid:number,id:string)=>api(''+cid+'/events/'+encodeURIComponent(id),undefined,'DELETE') as Promise<{deleted:string,reverted:string[]}>
