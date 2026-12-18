import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/router'
import { createClient } from '@/lib/supabase/client'
import { getCurrentPlan, planAllows } from '@/lib/feature-permissions'

type UserState = {
  id: string
  email: string | null
}

type StatementLine = {
  id: string
  user_id?: string | null
  work_title?: string | null
  platform?: string | null
  territory?: string | null
  units?: number | string | null
  amount_received?: number | string | null
  royalty_amount?: number | string | null
  statement_period?: string | null
  start_date?: string | null
  original_filename?: string | null
  created_at?: string | null
}

type AuditFlag = {
  id: string
  user_id: string
  severity: 'high' | 'medium' | 'low'
  status: string
  title: string | null
  description: string | null
  flag_type?: string | null
  created_at?: string | null
}

type PeriodPoint = {
  period: string
  label: string
  royalties: number
}

type AggregatedItem = {
  name: string
  royalties: number
  units: number
}

type RecentImport = {
  filename: string
  createdAt: string | null
  rows: number
  royalties: number
}

function getInitials(email: string | null) {
  if (!email) return 'U'

  const namePart = email.split('@')[0]
  const parts = namePart.split(/[.\-_ ]+/).filter(Boolean)

  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase()
  }

  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase()
}

function toNumber(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: value < 1 ? 4 : 2,
  }).format(value)
}

function formatCompactCurrency(value: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: value >= 1000 ? 'compact' : 'standard',
    minimumFractionDigits: value < 1 ? 2 : 0,
    maximumFractionDigits: value < 1 ? 4 : 1,
  }).format(value)
}

function getMonthKey(line: StatementLine) {
  if (line.start_date) {
    return line.start_date.slice(0, 7)
  }

  if (line.statement_period) {
    return line.statement_period
  }

  return 'Unknown'
}

function formatPeriodLabel(period: string) {
  const match = period.match(/^(\d{4})-(\d{2})$/)

  if (match) {
    const year = Number(match[1])
    const month = Number(match[2]) - 1

    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      year: '2-digit',
    }).format(new Date(year, month, 1))
  }

  return period
}

function SideNavPill({
  href,
  label,
  active = false,
}: {
  href: string
  label: string
  active?: boolean
}) {
  return (
    <Link
      href={href}
      className={`group block w-full rounded-2xl px-4 py-3 text-sm font-medium transition-all duration-200 ${
        active
          ? 'bg-gradient-to-r from-purple-600/20 to-fuchsia-500/10 text-white ring-1 ring-purple-400/25 shadow-[0_0_20px_rgba(168,85,247,0.12)]'
          : 'bg-white/[0.02] text-zinc-400 ring-1 ring-white/5 hover:bg-white/[0.05] hover:text-white hover:ring-white/10'
      }`}
    >
      <span className="flex items-center justify-between">
        {label}

        <span
          className={`h-2 w-2 rounded-full transition ${
            active
              ? 'bg-purple-400 shadow-[0_0_12px_rgba(168,85,247,0.8)]'
              : 'bg-transparent'
          }`}
        />
      </span>
    </Link>
  )
}

function StatCard({
  label,
  value,
  subtitle,
}: {
  label: string
  value: string
  subtitle?: string
}) {
  return (
    <div className="rounded-3xl border border-white/10 bg-gradient-to-b from-white/[0.05] to-white/[0.02] p-6 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-sm">
      <p className="text-[11px] uppercase tracking-[0.28em] text-zinc-500">
        {label}
      </p>

      <p className="mt-4 text-4xl font-semibold tracking-tight text-white">
        {value}
      </p>

      {subtitle ? (
        <p className="mt-2 text-xs text-zinc-500">{subtitle}</p>
      ) : null}

      <div className="mt-4 h-px w-full bg-gradient-to-r from-purple-500/30 via-white/10 to-transparent" />
    </div>
  )
}

function Panel({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section className="rounded-3xl border border-white/10 bg-gradient-to-b from-[#111114] to-[#0a0a0d] p-6 shadow-[0_8px_40px_rgba(0,0,0,0.35)]">
      <div className="mb-5 flex items-start justify-between gap-4">
        <div>
          <h3 className="text-xl font-semibold tracking-tight text-white">
            {title}
          </h3>

          {description ? (
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
              {description}
            </p>
          ) : null}
        </div>

        <div className="hidden h-3 w-3 rounded-full bg-purple-400/80 shadow-[0_0_14px_rgba(168,85,247,0.9)] md:block" />
      </div>

      {children}
    </section>
  )
}

function RoyaltyTrendChart({ data }: { data: PeriodPoint[] }) {
  const width = 900
  const height = 300
  const paddingLeft = 62
  const paddingRight = 24
  const paddingTop = 24
  const paddingBottom = 48

  const chartWidth = width - paddingLeft - paddingRight
  const chartHeight = height - paddingTop - paddingBottom

  if (!data.length) {
    return (
      <div className="flex h-[300px] items-center justify-center rounded-3xl border border-dashed border-white/10 bg-black/20 text-sm text-zinc-500">
        Import royalty data to display the earnings trend.
      </div>
    )
  }

  const maxValue = Math.max(...data.map((item) => item.royalties), 0.01)

  const points = data.map((item, index) => {
    const x =
      data.length === 1
        ? paddingLeft + chartWidth / 2
        : paddingLeft + (index / (data.length - 1)) * chartWidth

    const y =
      paddingTop +
      chartHeight -
      (item.royalties / maxValue) * chartHeight

    return {
      ...item,
      x,
      y,
    }
  })

  const polyline = points.map((point) => `${point.x},${point.y}`).join(' ')

  const gridLines = [0, 0.25, 0.5, 0.75, 1]

  return (
    <div className="overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[300px] min-w-[700px] w-full"
        role="img"
        aria-label="Royalty earnings over time"
      >
        <defs>
          <linearGradient id="royaltyArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a855f7" stopOpacity="0.30" />
            <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
          </linearGradient>
        </defs>

        {gridLines.map((ratio) => {
          const y = paddingTop + chartHeight * ratio
          const value = maxValue * (1 - ratio)

          return (
            <g key={ratio}>
              <line
                x1={paddingLeft}
                y1={y}
                x2={width - paddingRight}
                y2={y}
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="1"
              />

              <text
                x={paddingLeft - 12}
                y={y + 4}
                textAnchor="end"
                fill="#71717a"
                fontSize="11"
              >
                {formatCompactCurrency(value)}
              </text>
            </g>
          )
        })}

        {points.length > 1 ? (
          <polygon
            points={`${paddingLeft},${paddingTop + chartHeight} ${polyline} ${
              width - paddingRight
            },${paddingTop + chartHeight}`}
            fill="url(#royaltyArea)"
          />
        ) : null}

        {points.length > 1 ? (
          <polyline
            points={polyline}
            fill="none"
            stroke="#a855f7"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {points.map((point, index) => (
          <g key={`${point.period}-${index}`}>
            <circle
              cx={point.x}
              cy={point.y}
              r="5"
              fill="#c084fc"
              stroke="#3b0764"
              strokeWidth="3"
            >
              <title>
                {point.label}: {formatCurrency(point.royalties)}
              </title>
            </circle>

            {(data.length <= 8 ||
              index === 0 ||
              index === data.length - 1 ||
              index % Math.ceil(data.length / 7) === 0) && (
              <text
                x={point.x}
                y={height - 18}
                textAnchor="middle"
                fill="#71717a"
                fontSize="11"
              >
                {point.label}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  )
}

function EarningsBar({
  name,
  royalties,
  maximum,
  secondary,
}: {
  name: string
  royalties: number
  maximum: number
  secondary?: string
}) {
  const percentage =
    maximum > 0 ? Math.max((royalties / maximum) * 100, 2) : 0

  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-white">{name}</p>

          {secondary ? (
            <p className="mt-1 text-xs text-zinc-500">{secondary}</p>
          ) : null}
        </div>

        <p className="shrink-0 text-sm font-medium text-purple-200">
          {formatCurrency(royalties)}
        </p>
      </div>

      <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/[0.05]">
        <div
          className="h-full rounded-full bg-gradient-to-r from-purple-600 to-fuchsia-400"
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  )
}

export default function DashboardPage() {
  const supabase = useMemo(() => createClient(), [])
  const router = useRouter()

  const [user, setUser] = useState<UserState | null>(null)
  const [loading, setLoading] = useState(true)
  const [dashboardError, setDashboardError] = useState('')
  const [lines, setLines] = useState<StatementLine[]>([])
  const [auditFlags, setAuditFlags] = useState<AuditFlag[]>([])
  const [auditEnabled, setAuditEnabled] = useState(false)

  useEffect(() => {
    let active = true

    const loadDashboard = async () => {
      try {
        setLoading(true)
        setDashboardError('')

        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser()

        if (userError || !user) {
          await router.replace('/login')
          return
        }

        if (!active) return

        setUser({
          id: user.id,
          email: user.email ?? null,
        })

        let canAudit = false
        try {
          const plan = await getCurrentPlan(supabase)
          if (!active) return
          if (!planAllows(plan, 'dashboard')) {
            await router.replace('/pricing')
            return
          }
          canAudit = planAllows(plan, 'auditMonitoring')
          setAuditEnabled(canAudit)
          if (!canAudit) setAuditFlags([])
        } catch (subscriptionError) {
          console.error('Subscription check error:', subscriptionError)
          await router.replace('/pricing')
          return
        }

        const { data: statementData, error: statementError } =
          await supabase
            .from('statement_lines')
            .select(`
              id,
              user_id,
              work_title,
              platform,
              territory,
              units,
              amount_received,
              royalty_amount,
              statement_period,
              start_date,
              original_filename,
              created_at
            `)
            .order('start_date', { ascending: true })

        if (statementError) {
          throw new Error(statementError.message)
        }

        if (!active) return

        setLines((statementData ?? []) as StatementLine[])
        if (!canAudit) return

        const { data: auditData, error: auditError } =
          await supabase
            .from('audit_flags')
            .select(`
              id,
              user_id,
              severity,
              status,
              title,
              description,
              flag_type,
              created_at
            `)
            .eq('user_id', user.id)
            .eq('status', 'open')
            .order('created_at', { ascending: false })

        if (auditError) {
          throw new Error(auditError.message)
        }

        if (!active) return

        setAuditFlags((auditData ?? []) as AuditFlag[])
      } catch (error) {
        console.error('Dashboard load error:', error)

        if (active) {
          setDashboardError(
            error instanceof Error
              ? error.message
              : 'Unable to load dashboard data.'
          )
        }
      } finally {
        if (active) {
          setLoading(false)
        }
      }
    }

    loadDashboard()

    return () => {
      active = false
    }
  }, [router, supabase])

  const analytics = useMemo(() => {
    const totalRoyalties = lines.reduce(
      (sum, line) => sum + toNumber(line.royalty_amount),
      0
    )

    const totalCollected = lines.reduce(
      (sum, line) => sum + toNumber(line.amount_received),
      0
    )

    const totalUnits = lines.reduce(
      (sum, line) => sum + toNumber(line.units),
      0
    )

    const uniqueWorks = new Set(
      lines
        .map((line) => line.work_title?.trim())
        .filter((title): title is string => Boolean(title))
    ).size

    const periodMap = new Map<string, number>()

    for (const line of lines) {
      const period = getMonthKey(line)
      const current = periodMap.get(period) ?? 0

      periodMap.set(
        period,
        current + toNumber(line.royalty_amount)
      )
    }

    const royaltiesByPeriod: PeriodPoint[] = Array.from(
      periodMap.entries()
    )
      .map(([period, royalties]) => ({
        period,
        label: formatPeriodLabel(period),
        royalties,
      }))
      .sort((a, b) => {
        if (a.period === 'Unknown') return 1
        if (b.period === 'Unknown') return -1
        return a.period.localeCompare(b.period)
      })

    const workMap = new Map<string, AggregatedItem>()

    for (const line of lines) {
      const name = line.work_title?.trim() || 'Untitled work'

      const current = workMap.get(name) ?? {
        name,
        royalties: 0,
        units: 0,
      }

      current.royalties += toNumber(line.royalty_amount)
      current.units += toNumber(line.units)

      workMap.set(name, current)
    }

    const topWorks = Array.from(workMap.values())
      .sort((a, b) => b.royalties - a.royalties)
      .slice(0, 6)

    const platformMap = new Map<string, AggregatedItem>()

    for (const line of lines) {
      const name = line.platform?.trim() || 'Unknown source'

      const current = platformMap.get(name) ?? {
        name,
        royalties: 0,
        units: 0,
      }

      current.royalties += toNumber(line.royalty_amount)
      current.units += toNumber(line.units)

      platformMap.set(name, current)
    }

    const topPlatforms = Array.from(platformMap.values())
      .sort((a, b) => b.royalties - a.royalties)
      .slice(0, 6)

    const importMap = new Map<string, RecentImport>()

    for (const line of lines) {
      const filename =
        line.original_filename?.trim() || 'Imported statement'

      const current = importMap.get(filename) ?? {
        filename,
        createdAt: line.created_at ?? null,
        rows: 0,
        royalties: 0,
      }

      current.rows += 1
      current.royalties += toNumber(line.royalty_amount)

      if (
        line.created_at &&
        (!current.createdAt ||
          new Date(line.created_at) > new Date(current.createdAt))
      ) {
        current.createdAt = line.created_at
      }

      importMap.set(filename, current)
    }

    const recentImports = Array.from(importMap.values())
      .sort((a, b) => {
        const aTime = a.createdAt
          ? new Date(a.createdAt).getTime()
          : 0

        const bTime = b.createdAt
          ? new Date(b.createdAt).getTime()
          : 0

        return bTime - aTime
      })
      .slice(0, 5)

    return {
      totalRoyalties,
      totalCollected,
      totalUnits,
      uniqueWorks,
      royaltiesByPeriod,
      topWorks,
      topPlatforms,
      recentImports,
    }
  }, [lines])

  const auditSummary = useMemo(() => {
    return {
      total: auditFlags.length,
      high: auditFlags.filter((flag) => flag.severity === 'high').length,
      medium: auditFlags.filter((flag) => flag.severity === 'medium').length,
      low: auditFlags.filter((flag) => flag.severity === 'low').length,
    }
  }, [auditFlags])

  const initials = useMemo(
    () => getInitials(user?.email ?? null),
    [user]
  )

  if (loading) {
    return (
      <main className="min-h-screen bg-[#050507] text-white">
        <div className="flex min-h-screen items-center justify-center">
          <div className="rounded-3xl border border-white/10 bg-white/[0.03] px-6 py-4 text-sm text-zinc-400 shadow-[0_8px_40px_rgba(0,0,0,0.35)]">
            Loading dashboard...
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-[#050507] text-white">
      <div className="mx-auto max-w-[1600px] px-6 py-8">
        <div className="mb-8 flex items-center justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.28em] text-zinc-500">
              Dashboard
            </p>

            <h1 className="mt-2 text-4xl font-semibold tracking-tight text-white">
              Royelle Royalty Overview
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-2 text-sm text-zinc-400 md:block">
              Premium workspace
            </div>

            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-purple-500/20 bg-purple-500/10 text-sm font-semibold text-purple-200 shadow-[0_0_20px_rgba(168,85,247,0.15)]">
              {initials}
            </div>

            <button
              type="button"
              onClick={async () => {
                await supabase.auth.signOut()
                await router.push('/login')
              }}
              className="rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-2 text-sm font-medium text-white transition hover:bg-white/[0.06]"
            >
              Sign out
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-8 lg:self-start">
            <div className="rounded-3xl border border-white/10 bg-[#0b0b0e]/90 p-4 shadow-[0_10px_50px_rgba(0,0,0,0.35)]">
              <div className="mb-5 rounded-3xl border border-white/10 bg-gradient-to-br from-[#141018] to-[#09090b] p-4 shadow-[0_0_40px_rgba(168,85,247,0.08)]">
                <div className="flex items-center gap-3">
                  <Image
                    src="/logo.png"
                    alt="Royelle logo"
                    width={48}
                    height={48}
                    className="rounded-2xl object-contain"
                  />

                  <div>
                    <p className="text-xl font-semibold tracking-tight text-white">
                      Royelle
                    </p>

                    <p className="mt-0.5 text-xs uppercase tracking-[0.22em] text-purple-300/80">
                      Royalty intelligence
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <SideNavPill href="/dashboard" label="Dashboard" active />
                <SideNavPill href="/works" label="Works" />
                <SideNavPill href="/upload" label="Statements" />
                <SideNavPill href="/collaborations" label="Collaborations" />
                <SideNavPill href="/splits" label="Splits" />
                {auditEnabled && <SideNavPill href="/auditflags" label="Audit Flags" />}
                {auditEnabled && <SideNavPill href="/payouts" label="Payouts" />}
              </div>
            </div>
          </aside>

          <section className="min-w-0">
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
                <div>
                  <p className="text-sm uppercase tracking-[0.25em] text-zinc-500">
                    Premium analytics
                  </p>

                  <h2 className="mt-2 text-2xl font-semibold tracking-tight text-white md:text-3xl">
                    Catalog performance and royalty intelligence
                  </h2>
                </div>

                <Link
                  href="/upload"
                  className="inline-flex w-fit items-center rounded-2xl border border-purple-500/20 bg-purple-500/10 px-5 py-2.5 text-sm font-medium text-white shadow-[0_0_20px_rgba(168,85,247,0.12)] transition hover:bg-purple-500/15"
                >
                  + Import statement
                </Link>
              </div>

              {dashboardError ? (
                <div className="rounded-2xl border border-red-500/20 bg-red-500/10 px-5 py-4 text-sm text-red-200">
                  Dashboard error: {dashboardError}
                </div>
              ) : null}

              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-4">
                <StatCard
                  label="Total royalties"
                  value={formatCurrency(analytics.totalRoyalties)}
                  subtitle="Your Songtrust royalty amount"
                />

                <StatCard
                  label="Amount collected"
                  value={formatCurrency(analytics.totalCollected)}
                  subtitle="Collected before contractual share"
                />

                <StatCard
                  label="Total units"
                  value={Math.round(
                    analytics.totalUnits
                  ).toLocaleString()}
                  subtitle="Reported usage across statements"
                />

                <StatCard
                  label="Active works"
                  value={analytics.uniqueWorks.toLocaleString()}
                  subtitle="Unique imported song titles"
                />
              </div>

              <Panel
                title="Royalties over time"
                description="Your royalty earnings grouped by usage month."
              >
                <RoyaltyTrendChart
                  data={analytics.royaltiesByPeriod}
                />
              </Panel>

              <div className="grid gap-5 xl:grid-cols-2">
                <Panel
                  title="Top earning works"
                  description="Works ranked by total royalties credited to you."
                >
                  {analytics.topWorks.length ? (
                    <div className="space-y-6">
                      {analytics.topWorks.map((work) => (
                        <EarningsBar
                          key={work.name}
                          name={work.name}
                          royalties={work.royalties}
                          maximum={
                            analytics.topWorks[0]?.royalties ?? 0
                          }
                          secondary={`${Math.round(
                            work.units
                          ).toLocaleString()} units`}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-3xl border border-dashed border-white/10 bg-black/20 px-5 py-8 text-sm text-zinc-400">
                      No works imported yet.
                    </div>
                  )}
                </Panel>

                <Panel
                  title="Earnings by platform"
                  description="Royalty contribution from each reported source."
                >
                  {analytics.topPlatforms.length ? (
                    <div className="space-y-6">
                      {analytics.topPlatforms.map((platform) => (
                        <EarningsBar
                          key={platform.name}
                          name={platform.name}
                          royalties={platform.royalties}
                          maximum={
                            analytics.topPlatforms[0]?.royalties ?? 0
                          }
                          secondary={`${Math.round(
                            platform.units
                          ).toLocaleString()} units`}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-3xl border border-dashed border-white/10 bg-black/20 px-5 py-8 text-sm text-zinc-400">
                      No platform data imported yet.
                    </div>
                  )}
                </Panel>
              </div>

              <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
                <Panel
                  title="Recent statement imports"
                  description="Your most recently imported royalty files."
                >
                  {analytics.recentImports.length ? (
                    <div className="divide-y divide-white/[0.06]">
                      {analytics.recentImports.map((item) => (
                        <div
                          key={item.filename}
                          className="flex items-center justify-between gap-5 py-4 first:pt-0 last:pb-0"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-white">
                              {item.filename}
                            </p>

                            <p className="mt-1 text-xs text-zinc-500">
                              {item.rows.toLocaleString()} rows
                              {item.createdAt
                                ? ` · ${new Date(
                                    item.createdAt
                                  ).toLocaleDateString()}`
                                : ''}
                            </p>
                          </div>

                          <p className="shrink-0 text-sm font-medium text-purple-200">
                            {formatCurrency(item.royalties)}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-3xl border border-dashed border-white/10 bg-black/20 px-5 py-8 text-sm text-zinc-400">
                      No recent imports yet.
                    </div>
                  )}
                </Panel>

                {auditEnabled ? (
                <Panel
                  title="Alerts & audit"
                  description="Open royalty issues detected across your imported statements."
                >
                  {auditSummary.total > 0 ? (
                    <div className="space-y-5">
                      <div>
                        <p className="text-4xl font-semibold tracking-tight text-white">
                          {auditSummary.total}
                        </p>

                        <p className="mt-1 text-sm text-zinc-400">
                          {auditSummary.total === 1
                            ? 'open issue requires attention'
                            : 'open issues require attention'}
                        </p>
                      </div>

                      <div className="grid grid-cols-3 gap-3">
                        <div className="rounded-2xl border border-red-500/15 bg-red-500/[0.06] p-4">
                          <p className="text-[10px] uppercase tracking-[0.22em] text-red-300/70">
                            High
                          </p>
                          <p className="mt-2 text-2xl font-semibold text-red-200">
                            {auditSummary.high}
                          </p>
                        </div>

                        <div className="rounded-2xl border border-yellow-500/15 bg-yellow-500/[0.05] p-4">
                          <p className="text-[10px] uppercase tracking-[0.22em] text-yellow-300/70">
                            Medium
                          </p>
                          <p className="mt-2 text-2xl font-semibold text-yellow-200">
                            {auditSummary.medium}
                          </p>
                        </div>

                        <div className="rounded-2xl border border-purple-500/15 bg-purple-500/[0.06] p-4">
                          <p className="text-[10px] uppercase tracking-[0.22em] text-purple-300/70">
                            Low
                          </p>
                          <p className="mt-2 text-2xl font-semibold text-purple-200">
                            {auditSummary.low}
                          </p>
                        </div>
                      </div>

                      <div className="divide-y divide-white/[0.06]">
                        {auditFlags.slice(0, 3).map((flag) => (
                          <div
                            key={flag.id}
                            className="flex items-center justify-between gap-4 py-4"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-white">
                                {flag.title || 'Royalty issue detected'}
                              </p>

                              <p className="mt-1 text-xs capitalize text-zinc-500">
                                {flag.severity} priority
                              </p>
                            </div>

                            <span
                              className={`shrink-0 rounded-full px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] ${
                                flag.severity === 'high'
                                  ? 'bg-red-500/10 text-red-300 ring-1 ring-red-500/20'
                                  : flag.severity === 'medium'
                                    ? 'bg-yellow-500/10 text-yellow-300 ring-1 ring-yellow-500/20'
                                    : 'bg-purple-500/10 text-purple-300 ring-1 ring-purple-500/20'
                              }`}
                            >
                              {flag.severity}
                            </span>
                          </div>
                        ))}
                      </div>

                      <Link
                        href="/auditflags"
                        className="inline-flex w-full items-center justify-center rounded-2xl border border-purple-500/20 bg-purple-500/10 px-5 py-3 text-sm font-medium text-purple-100 transition hover:bg-purple-500/15"
                      >
                        View all {auditSummary.total} audit flags →
                      </Link>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="rounded-3xl border border-white/10 bg-black/20 px-5 py-6">
                        <p className="text-sm font-medium text-white">
                          No open issues detected
                        </p>

                        <p className="mt-2 text-sm leading-6 text-zinc-400">
                          There are currently no unresolved royalty audit flags.
                        </p>
                      </div>

                      <Link
                        href="/auditflags"
                        className="inline-flex items-center text-sm font-medium text-purple-300 transition hover:text-purple-200"
                      >
                        Open Audit Intelligence →
                      </Link>
                    </div>
                  )}
                </Panel>
                ) : (
                  <Panel title="Audit monitoring" description="Available on Pro and Teams.">
                    <Link href="/pricing" className="text-sm font-medium text-purple-300">
                      Compare plans →
                    </Link>
                  </Panel>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
