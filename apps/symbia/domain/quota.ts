export type MonthlyLimit = number|'unlimited'

export function amount(value:MonthlyLimit,unit:string) {
  return value==='unlimited' ? '无限配额' : value+(unit==='tokens'?' Token':' 美元')
}

export function usage(c:{spent?:number,unit?:string,monthlyLimit?:MonthlyLimit|null}) {
  const unit=c.unit || 'usd'
  const spent=c.spent || 0
  return typeof c.monthlyLimit==='number' ? spent+' / '+amount(c.monthlyLimit,unit) :
    amount(spent,unit)+(c.monthlyLimit==='unlimited'?' · 无限配额':'')
}
