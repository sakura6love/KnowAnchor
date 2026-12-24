import {Capacitor} from '@capacitor/core'
// 原生环境使用用户配置的服务器地址（持久化到 localStorage）；桌面浏览器保持相对路径。
const KEY='ka_server_base'
export const isNative=():boolean=>Capacitor.isNativePlatform()
export function getServerBase():string{
 if(!isNative())return ''
 const value=localStorage.getItem(KEY)||''
 return value.replace(/\/+$/,'')
}
export function setServerBase(value:string){
 localStorage.setItem(KEY,(value||'').trim().replace(/\/+$/,''))
}
export function apiUrl(path:string):string{
 const p=path.startsWith('/')?path:'/'+path
 return getServerBase()+p
}
