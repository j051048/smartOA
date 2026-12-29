export const extensions = ['food','meals','purchases','budgets'] as const
export type Extension = typeof extensions[number]
export type Modules = Record<Extension,boolean> & { version:number }
export function preset(version:number,enabled:boolean):Modules {
  return { version, food:enabled, meals:enabled, purchases:enabled, budgets:enabled }
}
export function enabled(config:Modules,key:string) {
  return !extensions.some(item => item === key && !config[item])
}
export function change(config:Modules,key:Extension) {
  const next = { ...config, [key]:!config[key] }
  if (key==='food' && !next.food) next.meals=false
  if (key==='meals' && next.meals) next.food=true
  if (key==='purchases' && next.purchases) next.budgets=true
  if (key==='budgets' && !next.budgets) next.purchases=false
  return next
}
export function validModules(value:Modules) {
  return !!value && Number.isSafeInteger(value.version) && value.version>0 &&
    extensions.every(k=>typeof value[k]==='boolean') && (!value.meals || value.food) && (!value.purchases || value.budgets)
}
