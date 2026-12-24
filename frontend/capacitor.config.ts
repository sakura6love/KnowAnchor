import type {CapacitorConfig} from '@capacitor/cli'

// App ID 严格匿名，不含任何学校/人名。
// androidScheme 取舍：
//  - 'https'：WebView 处于 https://localhost 安全上下文，但对 http://<LAN-IP> 明文请求会被
//    Android WebView 的混合内容 / Private Network Access 策略拦截，真机常“连不上”。
//  - 'http' ：WebView 处于 http://localhost（Chromium 仍将其视为安全上下文，getUserMedia 可用），
//    且与局域网 http://<LAN-IP>:8765 同为明文，无混合内容/PNA 拦截，真机可直连。
// 因此这里选择 'http'，配合 AndroidManifest 的 usesCleartextTraffic 与 network_security_config 放开明文。
// 生产环境建议后端切换 HTTPS 后再改回 'https'。
const config={
 appId:'com.knowanchor.app',
 appName:'知锚',
 webDir:'dist',
 server:{androidScheme:'http',hostname:'localhost',cleartext:true},
 android:{allowMixedContent:true}
} as CapacitorConfig

export default config
