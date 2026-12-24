import {useEffect,useState} from 'react'
import {Camera as CameraIcon,Settings as SettingsIcon,Download,RefreshCw,X,List} from 'lucide-react'
import {Capacitor} from '@capacitor/core'
import {Camera,CameraResultType,CameraSource} from '@capacitor/camera'
import {App as CapApp} from '@capacitor/app'
import {MobileCapture} from './MobileCapture'
import {api,type Props,type Course} from '../lib/api'
import {list,flush} from '../lib/offlineQueue'
import {getServerBase,setServerBase,apiUrl} from '../lib/platform'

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
   await props.send('photo','板书照片',await resp.blob())
  }catch(err){props.toast('拍照失败：'+String((err as Error).message||err))}
 }
 async function testConn(){
  if(noServer){setTestMsg('请先填写服务器地址并保存');return}
  setTestMsg('测试中…')
  try{
   const r=await fetch(apiUrl('/api/health'))
   if(!(r.headers.get('content-type')||'').includes('application/json'))throw new Error('服务器地址不正确或后端未返回 JSON（HTTP '+r.status+'）')
   const j=await r.json()
   setTestMsg('连接成功：'+j.mode+'（configured='+j.configured+'）')
  }catch(err){setTestMsg('连接失败：'+String((err as Error).message||err))}
 }
 async function checkUpdate(){
  if(noServer){setCheckMsg('请先填写服务器地址并保存');return}
  setCheckMsg('检查中…');setUpdate(null)
  try{
   const r=await fetch(apiUrl('/api/app/version'))
   if(!(r.headers.get('content-type')||'').includes('application/json'))throw new Error('服务器地址不正确或后端未返回 JSON（HTTP '+r.status+'）')
   const j:Update=await r.json()
   if(!j.available){setCheckMsg('暂无发布包');return}
   if(Number(j.version_code)>Number(version.code)){setUpdate(j);setCheckMsg('发现新版本')}
   else setCheckMsg('当前已是最新版本')
  }catch(err){setCheckMsg('检查失败：'+String((err as Error).message||err))}
 }
 async function retryQueue(){try{await flush();setQueueCount((await list()).length);props.toast('已尝试补传')}catch(err){props.toast(String((err as Error).message||err))}}
 return <div className={'mobile '+(native?'native':'preview')}>
  <div className="mbar">
   <strong style={{cursor:'pointer'}} onClick={()=>setShow('settings')}>{props.name}</strong><span className="push"/>
   {native&&<button onClick={shot}><CameraIcon/>拍板书</button>}
   <button onClick={()=>setShow('settings')}><SettingsIcon/>设置</button>
  </div>
  {noServer&&<div className="mnotice">请先点右上角「设置」填写服务器地址并测试连接</div>}
  <MobileCapture {...props}/>
  {show&&<div className="mdrawer">
   <div className="line"><b>设置</b><span className="push"/><button aria-label="关闭" onClick={()=>setShow('')}><X/></button></div>
   <section className="card settings">
    <h3>服务器地址</h3>
    <label>地址<input value={server} onChange={(e)=>setServer(e.target.value)} placeholder="http://192.168.x.x:8765"/></label>
    <div className="line"><button onClick={()=>{setServerBase(server);setTestMsg('已保存')}}>保存</button><button onClick={testConn}>测试连接</button></div>
    {testMsg&&<p>{testMsg}</p>}
    <hr/><h3>课程</h3>
    {props.courses.map((c)=><button key={c.id} className={'candidate '+(c.id===props.cid?'active':'')} onClick={()=>{props.open(c.id);setShow('')}}><List/>{c.name}</button>)}
    <hr/><h3>离线队列 · {queueCount}</h3>
    <button onClick={retryQueue}><RefreshCw/>立即补传</button>
    <hr/><h3>应用更新</h3>
    <p>当前版本 {version.name}（{version.code}）</p>
    <button onClick={checkUpdate}><Download/>检查更新</button>
    {checkMsg&&<p>{checkMsg}</p>}
    {update&&<div className="update"><b>新版本 {update.version_name}</b><p>{update.changelog}</p>{update.force_update&&<small>此版本为强制更新</small>}
     <button className="primary" onClick={()=>window.open(apiUrl(update.apk_url),'_blank')}><Download/>下载新版 APK</button></div>}
    <hr/><p className="note">{VERSION_NOTE}</p>
   </section>
  </div>}
 </div>
}
