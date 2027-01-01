export type Capacity = {
  staff:number; monthly:number; sizeMiB:number; existingGiB:number; months:number
}

// Planning assumptions, not a throughput guarantee. The school supplies aggregates only.
export function capacity({staff,monthly,sizeMiB,existingGiB,months}: Capacity) {
  if(!Number.isInteger(staff)||staff<1||staff>1000000||
     !Number.isInteger(monthly)||monthly<0||monthly>10000000||
     !Number.isFinite(sizeMiB)||sizeMiB<=0||sizeMiB>40||
     !Number.isFinite(existingGiB)||existingGiB<0||existingGiB>10000000||
     !Number.isInteger(months)||months<1||months>600)return
  const level=staff>5000||monthly>10000?2:staff>1000||monthly>2000?1:0
  const growthGiB=monthly*sizeMiB*2/1024
  const total=existingGiB+growthGiB*months
  return {cores:[4,8,16][level],memory:[8,16,32][level],growthGiB,
    diskGiB:Math.ceil((40+total)/0.8/50)*50}
}
