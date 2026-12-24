import type {CapacitorConfig} from '@capacitor/cli'

// App ID 严格匿名，不含任何学校/人名。androidScheme=https 使 WebView 运行在安全上下文（https://localhost），
// 便于 getUserMedia 录音；allowMixedContent 允许 WebView 向局域网 HTTP 后端发起请求（生产建议后端启用 HTTPS）。
const config={
 appId:'com.knowanchor.app',
 appName:'知锚',
 webDir:'dist',
 server:{androidScheme:'https',hostname:'localhost'},
 android:{allowMixedContent:true}
} as CapacitorConfig

export default config
