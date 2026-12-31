// Only synthetic schools can be selected. A run ID never supplies directories or ports.
export function labContext(run=process.env.SMARTOA_LAB_RUN){
  if(run!==undefined&&!/^[a-f0-9]{12}$/.test(run))throw new Error('演练批号必须为 12 位小写十六进制')
  const school=run?'rc'+run:'schooltest'
  const base=run?'/srv/smartoa-runs/'+school:'/srv'
  return Object.freeze({school,project:'school-'+school,network:school+'-private',
    site:run?base+'/'+school:'/srv/smartoa/schooltest',company:run?base+'/issuer':'/srv/lab-company',
    port:run?28080:18080,dbHost:'mysql.school.lan',restorePort:18081})
}
