import {Capacitor} from '@capacitor/core'
// 原生环境使用用户配置的服务器地址（持久化到 localStorage）；桌面浏览器保持相对路径。
const KEY='ka_server_base'
export const isNative=():boolean=>Capacitor.isNativePlatform()

// 去掉末尾的 / 与 /mobile，避免拼出 http://ip:8765/mobile/api/... 之类的错误地址。
function normalize(value:string):string{
 return (value||'').trim().replace(/\/+$/,'').replace(/\/mobile$/i,'').replace(/\/+$/,'')
}
export function getServerBase():string{
 if(!isNative())return ''
 return normalize(localStorage.getItem(KEY)||'')
}
export function setServerBase(value:string){
 localStorage.setItem(KEY,normalize(value))
}
export function apiUrl(path:string):string{
 const p=path.startsWith('/')?path:'/'+path
 return getServerBase()+p
}
