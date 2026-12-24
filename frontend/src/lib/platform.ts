import {Capacitor} from '@capacitor/core'
// 原生环境使用用户配置的服务器地址（持久化到 localStorage）；桌面浏览器保持相对路径。
const KEY='ka_server_base'
export const isNative=():boolean=>Capacitor.isNativePlatform()

// 归一化：去首尾/中间误输入空白、中文全角冒号转半角、去掉末尾 / 与 /mobile。
function normalize(value:string):string{
 return (value||'')
  .replace(/：/g,':')
  .replace(/\s+/g,'')
  .replace(/\/+$/,'')
  .replace(/\/mobile$/i,'')
  .replace(/\/+$/,'')
}
export function getServerBase():string{
 if(!isNative())return ''
 return normalize(localStorage.getItem(KEY)||'')
}
export function setServerBase(value:string){
 localStorage.setItem(KEY,normalize(value))
}
// 校验服务器地址，返回可读中文错误（空串表示可用）。
export function serverProblem(value:string):string{
 const v=normalize(value)
 if(!v)return '请填写服务器地址'
 if(/0\.0\.0\.0/.test(v))return '请填写电脑的局域网 IPv4（如 10.236.14.177），不要填 0.0.0.0'
 if(!/^https?:\/\/[^\s/]+/i.test(v))return '地址需以 http:// 或 https:// 开头（可填写 http://10.236.14.177:8765）'
 return ''
}
export function apiUrl(path:string):string{
 const p=path.startsWith('/')?path:'/'+path
 return getServerBase()+p
}
