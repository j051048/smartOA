import { request } from './api'
import { preset, validModules, type Modules } from '../../shared/school-modules'
export async function getModules(){
  try {
    const config=await request<Modules>('/auth/modules')
    if(validModules(config)) return config
  } catch { /* 核心办公和已有待办在刷新时仍可打开 */ }
  return preset(0,false)
}
