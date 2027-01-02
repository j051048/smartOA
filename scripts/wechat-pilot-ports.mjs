// WxPilot is compiled with fixed loopback ports. Never talk to an existing listener.
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'

export async function listenLocal(server, port, retries = 20) {
  for (let i = 0;; i++) {
    try {
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
      return
    } catch (err) {
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err
      if (i >= retries || err.code !== 'EADDRINUSE') {
        throw Error(`WechatTest needs 127.0.0.1:${port} (${err.code}). Run Accounts separately from WSL deployment / restore. No existing service was stopped.`)
      }
      await pause(250)
    }
  }
}

export function startedWxPilot(log, pid) {
  // The preflight socket must close before Java binds. If another process wins that
  // race, do not even send the readiness request to its API.
  return log.includes('with PID ' + pid + ' ') && log.includes('Started WxPilot in ')
}
