export const planPricing = {
  starter: { name: 'Starter', monthly: 1900, yearly: 19000 },
  pro: { name: 'Pro', monthly: 4900, yearly: 49000 },
  team: { name: 'Teams', monthly: 14900, yearly: 149000 },
} as const

export type PlanKey = keyof typeof planPricing
export type BillingCycle = 'monthly' | 'yearly'

export function formatPlanPrice(plan: PlanKey, cycle: BillingCycle) {
  const amount = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
  }).format(planPricing[plan][cycle] / 100)
  return `${amount}/${cycle === 'monthly' ? 'mo' : 'yr'}`
}
