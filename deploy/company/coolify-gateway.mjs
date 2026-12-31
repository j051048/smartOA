import {lookup} from 'node:dns/promises'
import {isIPv4} from 'node:net'
import {get} from 'node:http'
import {fileURLToPath} from 'node:url'
import {startGateway} from '../../scripts/company-gateway-server.mjs'

export function proxyCheck(name,resolve=lookup){
  if(!isIPv4(name)&&!/^[a-z][a-z0-9-]{0,62}$/.test(name))throw Error('无效的代理服务名')
  return async address=>{
    if(!isIPv4(address))return false
    if(isIPv4(name))return name===address
    // Re-resolve on each call. Reject ambiguous aliases after a proxy restart.
    try{
      const peers=await resolve(name,{family:4,all:true})
      return peers.length===1&&peers[0].address===address
    }catch{return false}
  }
}

const port=8080,origin=process.env.GATEWAY_ORIGIN
if(process.argv[1]===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  try{
    if(process.argv[2]==='health'){
      const req=get({host:'127.0.0.1',port,path:'/gateway/v1/health',agent:false,
        headers:{host:new URL(origin).host,'x-forwarded-proto':'https'},signal:AbortSignal.timeout(3000)},res=>{
        res.resume()
        if(res.statusCode!==200)process.exitCode=1
      })
      req.on('error',()=>{process.exitCode=1})
    }else{
      const trustPeer=proxyCheck(process.env.GATEWAY_PROXY||'coolify-proxy')
      const server=await startGateway(['--origin',origin,'--port',String(port),
        '--data','/srv/smartoa-company/data','--public','/etc/smartoa-gateway/issuer.pub',
        '--config','/etc/smartoa-gateway/gateway.json'],{trustPeer})
      for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close())
      console.log('公司 AI 网关已就绪，仅允许受信代理和容器内健康检查')
    }
  }catch{
    console.error('请核对网关域名、代理名、路由、文件权限、台账版本及签发公钥')
    process.exitCode=1
  }
}
