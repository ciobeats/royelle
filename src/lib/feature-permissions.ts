import type { SupabaseClient } from '@supabase/supabase-js'
import type { PlanKey } from './plan-pricing'

export type RoyelleFeature =
  | 'dashboard'
  | 'statementImport'
  | 'basicCollaboration'
  | 'manageCollaboration'
  | 'auditMonitoring'
  | 'payouts'

const requiredPlan = {
  dashboard: 1,
  statementImport: 1,
  basicCollaboration: 1,
  manageCollaboration: 2,
  auditMonitoring: 2,
  payouts: 2,
} satisfies Record<RoyelleFeature, number>

const rank = { starter: 1, pro: 2, team: 3 } satisfies Record<PlanKey, number>

export function planAllows(plan: PlanKey | null, feature: RoyelleFeature) {
  return plan !== null && rank[plan] >= requiredPlan[feature]
}

export async function getCurrentPlan(supabase: SupabaseClient): Promise<PlanKey | null> {
  // The database resolves the authenticated actor, expiry, and tenant-local grant;
  // a browser-provided user ID or plan is never an input.
  const { data, error } = await supabase.rpc('royelle_current_plan')
  if (error) throw error
  return data === 'starter' || data === 'pro' || data === 'team' ? data : null
}

export async function hasFeature(supabase: SupabaseClient, feature: RoyelleFeature) {
  return planAllows(await getCurrentPlan(supabase), feature)
}
