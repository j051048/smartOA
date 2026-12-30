// Resolve a real executable path so the Windows rehearsal records the Java runtime digest.
import {statSync} from 'node:fs'
import {delimiter,isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'

export function pilotJava(base=fileURLToPath(new URL('../',import.meta.url)),env=process.env){
  const tools=[join(base,'.local/jdk-25.0.5.1+2/bin')]
  if(env.JAVA_HOME&&isAbsolute(env.JAVA_HOME))tools.push(join(env.JAVA_HOME,'bin'))
  for(const dir of [...tools,...(env.PATH||'').split(delimiter)].filter(isAbsolute)){
    const candidate=join(dir,'java.exe')
    if(statSync(candidate,{throwIfNoEntry:false})?.isFile())return candidate
  }
  throw new Error('Windows rehearsal requires JDK 25. Configure JAVA_HOME or PATH before continuing.')
}
