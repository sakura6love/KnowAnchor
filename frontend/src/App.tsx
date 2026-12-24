import {createRoot} from 'react-dom/client'
import {useState,useEffect,useRef} from 'react'
import {Anchor,Columns3,Smartphone,Library,Brain,ScrollText,GitBranch,CircleHelp,WifiOff,Wifi} from 'lucide-react'
import {Capacitor} from '@capacitor/core'
import {Network} from '@capacitor/network'
import {Workbench} from './pages/Workbench'
import {MobileCapture} from './pages/MobileCapture'
import {Mobile} from './pages/Mobile'
import {CourseDashboard,Memory,Report} from './pages/CourseDashboard'
import {ConceptGraph} from './pages/ConceptGraph'
import {Confusions} from './pages/Confusions'
import {api,type Course,type State,type Entry} from './lib/api'
import {save,flush,list} from './lib/offlineQueue'
import {isNative,getServerBase} from './lib/platform'
import './style.css'

const MODE_TEXT:Record<string,string>={
 REMOTE_READY:'远程待调用',REMOTE_AI:'远程在线',REMOTE_ERROR:'调用异常·已降级',LOCAL_FALLBACK:'本地模式'}
const TABS=[{icon:Columns3,label:'工作台'},{icon:Smartphone,label:'采集'},{icon:Library,label:'课程'},{icon:Brain,label:'记忆'},{icon:ScrollText,label:'报告'},{icon:GitBranch,label:'概念脉络'},{icon:CircleHelp,label:'疑问诊所'}]

function App(){
 const [courses,setCourses]=useState<Course[]>([])
 const [cid,set]=useState(1)
 const [state,update]=useState<State>({events:[],chapters:[],aliases:[],tree:[]})
 const [demo,script]=useState<string[]>([])
 const [status,statusSet]=useState<{mode:string,last_error:string}>({mode:'',last_error:''})
 const [detail,showDetail]=useState(false)
 const [tab,go]=useState(0)
 const [paused,pause]=useState(false)
 const [busy,setBusy]=useState('')
 const [online,setOnline]=useState<boolean>(typeof navigator==='undefined'?true:navigator.onLine)
 const [queue,drafts]=useState<Entry[]>([])
 const [toastMsg,setToast]=useState('')
 const [asr,setAsr]=useState<boolean|undefined>(undefined)
 const [speech,setSpeech]=useState(false)
 const lock=useRef(false),active=useRef(cid),toastTimer=useRef<number|undefined>(undefined)
 active.current=cid
 const native=Capacitor.isNativePlatform()
 const showMobile=native||location.pathname.replace(/\/+$/,'').endsWith('/mobile')
 function toast(message:string){
  setToast(message)
  if(toastTimer.current)window.clearTimeout(toastTimer.current)
  toastTimer.current=window.setTimeout(()=>setToast(''),3200)
 }
 function toEntries(rows:{id:string,time:number,kind:string,text:string,session:string}[]):Entry[]{
  return rows.map((row)=>({id:row.id,time:row.time,kind:row.kind,text:row.text,session:row.session,media:'',revision:1}))
 }
 useEffect(()=>{ // 真机/浏览器统一用 @capacitor/network 监听联网状态
  let handle:{remove:()=>void}|undefined
  void Network.getStatus().then((s)=>setOnline(s.connected)).catch(()=>{})
  void Network.addListener('networkStatusChange',(s)=>setOnline(s.connected)).then((h)=>{handle=h}).catch(()=>{})
  return ()=>{handle?.remove?.()}
 },[])
 async function refresh(){
  const data=await api(cid+'/state')
  if(cid===active.current)update(data)
 }
 async function sync(){
  const rows=await list()
  drafts(toEntries(rows as {id:string,time:number,kind:string,text:string,session:string}[]))
  // 原生 App 未配置服务器地址时，绝不发起 /api 请求（否则会命中本地 index.html 返回 HTML）。
  if(isNative()&&!getServerBase()){statusSet({mode:'',last_error:''});toast('请先点右上角「设置」填写服务器地址并测试连接');return}
  if(lock.current||paused||!online)return
  lock.current=true
  try{
   if(rows.length){setBusy(rows[0].id);await flush()}
   const data=await api('courses')
   setCourses(data.courses);script(data.demo)
   try{const h=await api('health');statusSet({mode:h.mode||data.mode,last_error:h.last_error||''});setAsr(!!h.asr)}
   catch{statusSet({mode:data.mode,last_error:''})}
   await refresh()
  }catch(error){toast(String(error))}
  finally{drafts(toEntries((await list()) as {id:string,time:number,kind:string,text:string,session:string}[]));setBusy('');lock.current=false}
 }
 useEffect(()=>{
  void sync()
  const timer=window.setInterval(sync,4000)
  const handler=()=>{void sync()}
  window.addEventListener('online',handler)
  return ()=>{window.clearInterval(timer);window.removeEventListener('online',handler)}
 },[cid,paused,online])
 async function send(kind:string,text:string,file?:Blob,time?:number){
  try{await save(cid,kind,text,file,time);await sync()}catch(error){toast(String(error));throw error}
 }
 async function sendAudio(file:Blob){ // 与文本/照片同走 IndexedDB 队列，稳定 id 防重
  setSpeech(true)
  try{
   const type=file.type||'audio/webm'
   const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':type.includes('wav')?'wav':'webm'
   await save(cid,'audio','课堂录音',file,Date.now(),{name:'clip-'+Date.now()+'.'+ext,mime:type})
   await sync()
  }finally{setSpeech(false)}
 }
 function open(id:number,page=1){void page;set(id);update({events:[],chapters:[],aliases:[],tree:[]});go(0)}
 const name=courses.find((course)=>course.id===cid)?.name||'示例课程'
 const props={cid,name,state,refresh,send,queue,busy,paused,pause,online,toast,asr,transcribing:speech,sendAudio}

 if(showMobile){
  return <><Mobile {...props} courses={courses} open={open}/>{toastMsg&&<div className="toast mobile-toast">{toastMsg}</div>}</>
 }
 const label=MODE_TEXT[status.mode]||'连接中'
 const tip=status.mode==='REMOTE_ERROR'?(status.last_error||'远程调用异常，已降级本地'):label
 const pages=[<Workbench {...props} demo={demo} key={'w'+cid}/>,<MobileCapture {...props} key={'m'+cid}/>,
  <CourseDashboard {...props} courses={courses} open={open}/>,<Memory {...props}/>,<Report {...props}/>,
  <ConceptGraph {...props} open={open}/>,<Confusions {...props} open={open}/>]
 return <>
  <div className="app">
   <aside className="rail">
    <div className="brand" title="知锚 KnowAnchor"><Anchor/></div>
    <nav className="railnav">{TABS.map((item,index)=>{const Icon=item.icon
      return <button key={item.label} title={item.label} aria-label={item.label} className={tab===index?'on':''} onClick={()=>go(index)}><Icon/><span>{item.label}</span></button>})}</nav>
    <div className="railfoot"><button title={paused?'恢复同步':'模拟断网'} aria-label="网络开关" onClick={()=>pause(!paused)}>{paused?<Wifi/>:<WifiOff/>}</button></div>
   </aside>
   <div className="main">
    <header className="topbar">
     <div className="crumb"><span className="dot"/>{name} · {TABS[tab].label}</div>
     <span className="spacer"/>
     <small className="syncstate">{busy?'同步中':queue.length?queue.length+' 待传':(!online?'离线':paused?'已暂停':'')}</small>
     <select className="coursesel" aria-label="当前课程" value={cid} disabled={paused} onChange={(event)=>open(+event.target.value)}>{courses.map((course)=><option key={course.id} value={course.id}>{course.name}</option>)}</select>
     <button className={'statuspill '+(status.mode||'').toLowerCase()} title={tip} aria-label="运行状态" onClick={()=>showDetail(!detail)}><i/>{label}</button>
    </header>
    {detail&&<div className="statusdetail">运行模式：{status.mode||'—'}　{status.mode==='REMOTE_ERROR'?('最近错误：'+(status.last_error||'（无摘要）')):'最近无远程错误'}</div>}
    <div className="content">{pages[tab]}</div>
   </div>
  </div>
  {toastMsg&&<div className="toast">{toastMsg}</div>}
 </>
}
createRoot(document.getElementById('root')!).render(<App/>)
