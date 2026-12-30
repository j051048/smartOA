// Independent test phone. Accepts only a synthetic seed obtained during a local fixture.
import {createHmac} from 'node:crypto'
import assert from 'node:assert/strict'
export function phone(secret,now=Date.now()){
  assert.ok(/^[A-Z2-7]{32}$/.test(secret))
  const bits=Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('')
  const key=Buffer.from(bits.match(/.{8}/g).map(v=>Number.parseInt(v,2)))
  const counter=Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now/30000)))
  const bytes=createHmac('sha1',key).update(counter).digest()
  return String((bytes.readUInt32BE(bytes.at(-1)&15)&2147483647)%1000000).padStart(6,'0')
}
