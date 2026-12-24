import {useEffect,useState} from 'react'
import {Download,RefreshCw,X,List} from 'lucide-react'
import {Capacitor,CapacitorHttp} from '@capacitor/core'
import {Camera,CameraResultType,CameraSource} from '@capacitor/camera'
import {App as CapApp} from '@capacitor/app'
import {MobileCapture} from './MobileCapture'
import {api,type Props,type Course} from '../lib/api'
import {list,flush} from '../lib/offlineQueue'
import {getServerBase,setServerBase,apiUrl,serverProblem} from '../lib/platform'

const VERSION_NOTE='当前版本为 WebView/Capacitor 混合原生应用（支持真机采集、离线缓存与远程精校）；端侧离线 ASR 插件将在后续版本接入'
type Update={version_code:number,version_name:string,changelog:string,apk_url:string,force_update:boolean,available:boolean}

export function Mobile(props:Props&{courses:Course[],open:(id:number,page?:number)=>void}){
 const native=Capacitor.isNativePlatform()
 const noServer=native&&!getServerBase()
 const [show,setShow]=useState('')
 const [server,setServer]=useState(getServerBase())
 const [testMsg,setTestMsg]=useState('')
 const [version,setVersion]=useState<{name:string,code:string}>({name:'—',code:'0'})
 const [update,setUpdate]=useState<Update|null>(null)
 const [checkMsg,setCheckMsg]=useState('')
 const [queueCount,setQueueCount]=useState(0)
 useEffect(()=>{void CapApp.getInfo().then((i)=>setVersion({name:i.version,code:i.build})).catch(()=>{})},[])
 useEffect(()=>{if(show)void list().then((rows)=>setQueueCount(rows.length)).catch(()=>{})},[show])
 useEffect(()=>{if(noServer)setShow('settings')},[noServer])
 async function shot(){
  try{
   const photo=await Camera.getPhoto({resultType:CameraResultType.Uri,source:CameraSource.Camera,quality:70})
   if(!photo.webPath)throw new Error('未获取到照片')
   const resp=await fetch(photo.webPath)
   props.send('photo','板书照片',await resp.blob())
  }catch(err){props.toast('拍照失败：'+String((err as Error).message||err))}
 }
 function saveServerField(){
  const problem=serverProblem(server)
  if(problem){setTestMsg(problem);return}
  setServerBase(server);setServer(server.trim());setTestMsg('已保存，可点“测试连接”验证')
 }
 async function testConn(){
  const problem=serverProblem(server)
  if(problem){setTestMsg(problem);return}
  setServerBase(server);setServer(server.trim())        // 自动保存输入框当前值
  const url=apiUrl('/api/health')
  setTestMsg('测试中… '+url)
  try{
   const r=await fetch(url)
   if(!(r.headers.get('content-type')||'').includes('application/json'))throw new Error('HTTP '+r.status+' 非 JSON')
   const j=await r.json()
   setTestMsg('连接成功：'+j.mode+'（configured='+j.configured+'）')
  }catch(err){
   const e=err as Error
   // 原生环境：WebView fetch 被明文/私有网络策略拦截时，用 CapacitorHttp 原生请求回退诊断
   // （不开启全局 CapacitorHttp.enabled，避免破坏音频/照片 FormData 上传）
   if(native && e.name==='TypeError' && /failed to fetch/i.test(e.message)){
    try{
     const res=await CapacitorHttp.get({url})
     const data=typeof res.data==='string'?JSON.parse(res.data):res.data
     setTestMsg(`WebView 被拦截，但原生 HTTP 已连通：${url}（HTTP ${res.status}, mode=${data?.mode}）→ 属 WebView 明文/私有网络策略拦截`)
     return
    }catch(nativeErr){
     const ne=nativeErr as Error
     setTestMsg(`原生 HTTP 也失败：${ne.name}: ${ne.message} → 请检查 INTERNET 权限 / 明文放行 / 热点路由`)
     return
    }
   }
   setTestMsg(`请求失败：${url}（${e.name}: ${e.message}）`)
  }
 }
 async function checkUpdate(){
  const problem=serverProblem(server)
  if(problem){setCheckMsg(problem);return}
  setServerBase(server);setServer(server.trim())
  const url=apiUrl('/api/app/version')
  setCheckMsg('检查中… '+url);setUpdate(null)
  try{
   const r=await fetch(url)
   if(!(r.headers.get('content-type')||'').includes('application/json'))throw new Error('HTTP '+r.status+' 非 JSON')
   const j:Update=await r.json()
   if(!j.available){setCheckMsg('暂无发布包');return}
   if(Number(j.version_code)>Number(version.code)){setUpdate(j);setCheckMsg('发现新版本')}
   else setCheckMsg('当前已是最新版本')
  }catch(err){
   const e=err as Error
   setCheckMsg(`请求失败：${url}（${e.name}: ${e.message}）`)
  }
 }
 async function retryQueue(){try{await flush();setQueueCount((await list()).length);props.toast('已尝试补传')}catch(err){props.toast(String((err as Error).message||err))}}
 return <div className={'mobile '+(native?'native':'preview')}>
  <MobileCapture {...props} asr={props.asr} onSettings={()=>setShow('settings')} onShot={native?shot:undefined}/>
  {show&&<div className="sheet-backdrop" onClick={()=>setShow('')}>
   <section className="sheet-panel" onClick={(event)=>event.stopPropagation()}>
    <div className="sheet-handle"/>
    <header className="sheet-head"><b>设置</b>
     <button aria-label="关闭设置" onClick={()=>setShow('')}><X/></button>
    </header>
    <div className="sheet-body">
     <h3>服务器地址</h3>
     <label>地址<input value={server} onChange={(e)=>setServer(e.target.value)} placeholder="http://10.236.14.177:8765"/></label>
     <div className="line"><button onClick={saveServerField}>保存</button><button onClick={testConn}>测试连接</button></div>
     {testMsg&&<p>{testMsg}</p>}
     <h3>课程选择</h3>
     {props.courses.map((c)=><button key={c.id} className={'candidate '+(c.id===props.cid?'active':'')} onClick={()=>{props.open(c.id);setShow('')}}><List/>{c.name}</button>)}
     <h3>离线队列 · {queueCount}</h3>
     <button onClick={retryQueue}><RefreshCw/>立即补传</button>
     <h3>应用更新</h3>
     <p>当前版本 {version.name}（{version.code}）</p>
     <button onClick={checkUpdate}><Download/>检查更新</button>
     {checkMsg&&<p>{checkMsg}</p>}
     {update&&<div className="update"><b>新版本 {update.version_name}</b><p>{update.changelog}</p>{update.force_update&&<small>此版本为强制更新</small>}
      <button className="primary" onClick={()=>window.open(apiUrl(update.apk_url),'_blank')}><Download/>下载新版 APK</button></div>}
     <p className="note">{VERSION_NOTE}</p>
    </div>
   </section>
  </div>}
 </div>
}
