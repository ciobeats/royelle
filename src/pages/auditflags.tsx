import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/router'
import { createClient } from '@/lib/supabase/client'
import { hasFeature } from '@/lib/feature-permissions'

type Severity = 'high' | 'medium' | 'low'
type FlagStatus = 'open' | 'resolved' | 'dismissed'
type FilterType = 'all' | Severity

type StatementLine = {
  id: string
  user_id: string
  work_title: string | null
  platform: string | null
  units: number | string | null
  amount_received: number | string | null
  contractual_rate: number | string | null
  royalty_amount: number | string | null
  isrc: string | null
  original_filename: string | null
}

type AuditFlag = {
  id: string
  user_id: string
  statement_line_id: string | null
  flag_type: string
  severity: Severity
  status: FlagStatus
  title: string
  description: string | null
  expected_value: string | null
  actual_value: string | null
  created_at: string
  resolved_at: string | null
}

type NewFlag = {
  user_id: string
  statement_line_id: string
  flag_type: string
  severity: Severity
  status: 'open'
  title: string
  description: string
  expected_value: string | null
  actual_value: string | null
}

function numberValue(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value)
}

function buildFlags(
  line: StatementLine,
  userId: string
): NewFlag[] {
  const flags: NewFlag[] = []

  const units = numberValue(line.units)
  const royalty = numberValue(line.royalty_amount)
  const amountReceived = numberValue(line.amount_received)

  // HIGH — missing work title
  if (!line.work_title?.trim()) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'missing_work_title',
      severity: 'high',
      status: 'open',
      title: 'Missing work title',
      description:
        'Royelle could not identify a work title for this royalty statement line.',
      expected_value: 'A recognizable work title',
      actual_value: 'Missing',
    })
  }

  // HIGH — usage but no royalty
  if (units > 0 && royalty === 0) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'zero_royalty_with_usage',
      severity: 'high',
      status: 'open',
      title: 'Usage reported with no royalty',
      description: `${units.toLocaleString()} units were reported${
        line.platform ? ` by ${line.platform}` : ''
      }, but no royalty was credited.`,
      expected_value: 'Royalty amount greater than $0.00',
      actual_value: `${units.toLocaleString()} units · ${money(royalty)}`,
    })
  }

  // HIGH — negative royalty
  if (royalty < 0) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'negative_royalty',
      severity: 'high',
      status: 'open',
      title: 'Negative royalty detected',
      description:
        'This statement line contains a negative royalty. It may represent an adjustment, reversal, recoupment, or correction and should be reviewed.',
      expected_value: '$0.00 or greater',
      actual_value: money(royalty),
    })
  }

  // MEDIUM — missing platform
  if (!line.platform?.trim()) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'missing_platform',
      severity: 'medium',
      status: 'open',
      title: 'Missing royalty source',
      description:
        'Royelle could not identify the platform or source associated with this royalty line.',
      expected_value: 'A royalty source or platform',
      actual_value: 'Missing',
    })
  }

  // MEDIUM — money collected but no royalty credited
  if (amountReceived > 0 && royalty === 0) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'collected_without_royalty',
      severity: 'medium',
      status: 'open',
      title: 'Collected amount with no royalty credited',
      description:
        'The statement reports an amount received, but the royalty credited to the payee is zero.',
      expected_value: 'A royalty amount when money was collected',
      actual_value: `${money(amountReceived)} collected · ${money(
        royalty
      )} royalty`,
    })
  }

  // MEDIUM — credited royalty greater than amount received
  if (amountReceived >= 0 && royalty > amountReceived) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'royalty_exceeds_amount_received',
      severity: 'medium',
      status: 'open',
      title: 'Royalty exceeds amount received',
      description:
        'The royalty credited is greater than the reported amount received. Review the source statement and mapping.',
      expected_value: `Royalty ≤ ${money(amountReceived)}`,
      actual_value: money(royalty),
    })
  }

  // LOW — missing ISRC
  if (!line.isrc?.trim()) {
    flags.push({
      user_id: userId,
      statement_line_id: line.id,
      flag_type: 'missing_isrc',
      severity: 'low',
      status: 'open',
      title: 'ISRC not provided',
      description:
        'No ISRC was included for this statement line. This may be normal for some publishing royalty data, but Royelle is surfacing it for metadata review.',
      expected_value: 'ISRC when applicable',
      actual_value: 'Missing',
    })
  }

  return flags
}

function severityClasses(severity: Severity) {
  if (severity === 'high') {
    return 'border-red-500/25 bg-red-500/10 text-red-300'
  }

  if (severity === 'medium') {
    return 'border-amber-500/25 bg-amber-500/10 text-amber-300'
  }

  return 'border-purple-500/25 bg-purple-500/10 text-purple-300'
}

export default function AuditFlagsPage() {
  const supabase = useMemo(() => createClient(), [])
  const router = useRouter()

  const [flags, setFlags] = useState<AuditFlag[]>([])
  const [statementLines, setStatementLines] = useState<StatementLine[]>([])
  const [loading, setLoading] = useState(true)
  const [runningAudit, setRunningAudit] = useState(false)
  const [message, setMessage] = useState('')
  const [filter, setFilter] = useState<FilterType>('all')
  const [allowed, setAllowed] = useState(false)

  const loadData = async () => {
    setLoading(true)
    setMessage('')

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser()

      if (userError || !user) {
        await router.replace('/login')
        return
      }

      if (!(await hasFeature(supabase, 'auditMonitoring'))) {
        setAllowed(false)
        setFlags([])
        setStatementLines([])
        await router.replace('/pricing')
        return
      }

      const { data: linesData, error: linesError } = await supabase
        .from('statement_lines')
        .select(`
          id,
          user_id,
          work_title,
          platform,
          units,
          amount_received,
          contractual_rate,
          royalty_amount,
          isrc,
          original_filename
        `)
        .eq('user_id', user.id)

      if (linesError) {
        throw new Error(linesError.message)
      }

      const { data: flagsData, error: flagsError } = await supabase
        .from('audit_flags')
        .select(`
          id,
          user_id,
          statement_line_id,
          flag_type,
          severity,
          status,
          title,
          description,
          expected_value,
          actual_value,
          created_at,
          resolved_at
        `)
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })

      if (flagsError) {
        throw new Error(flagsError.message)
      }

      setAllowed(true)
      setStatementLines((linesData ?? []) as StatementLine[])
      setFlags((flagsData ?? []) as AuditFlag[])
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `Unable to load audit data: ${error.message}`
          : 'Unable to load audit data.'
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  const runAudit = async () => {
    setRunningAudit(true)
    setMessage('')

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser()

      if (userError || !user) {
        await router.replace('/login')
        return
      }

      if (!(await hasFeature(supabase, 'auditMonitoring'))) {
        setAllowed(false)
        setFlags([])
        setStatementLines([])
        await router.replace('/pricing')
        return
      }

      const { data: linesData, error: linesError } = await supabase
        .from('statement_lines')
        .select(`
          id,
          user_id,
          work_title,
          platform,
          units,
          amount_received,
          contractual_rate,
          royalty_amount,
          isrc,
          original_filename
        `)
        .eq('user_id', user.id)

      if (linesError) {
        throw new Error(linesError.message)
      }

      const lines = (linesData ?? []) as StatementLine[]

      if (!lines.length) {
        setMessage(
          'No statement lines were found. Import a royalty statement first.'
        )
        return
      }

      const generatedFlags = lines.flatMap((line) =>
        buildFlags(line, user.id)
      )

      if (!generatedFlags.length) {
        setMessage(
          `Audit complete. Royelle analyzed ${lines.length.toLocaleString()} statement lines and found no issues.`
        )

        await loadData()
        return
      }

      const { error: insertError } = await supabase
        .from('audit_flags')
        .upsert(generatedFlags, {
          onConflict: 'statement_line_id,flag_type',
          ignoreDuplicates: true,
        })

      if (insertError) {
        throw new Error(insertError.message)
      }

      await loadData()

      setMessage(
        `Audit complete. Royelle analyzed ${lines.length.toLocaleString()} statement lines and detected ${generatedFlags.length.toLocaleString()} potential issues.`
      )
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `Audit failed: ${error.message}`
          : 'Audit failed.'
      )
    } finally {
      setRunningAudit(false)
    }
  }

  const updateFlagStatus = async (
    flagId: string,
    status: 'resolved' | 'dismissed'
  ) => {
    try {
      if (!(await hasFeature(supabase, 'auditMonitoring'))) {
        setAllowed(false)
        await router.replace('/pricing')
        return
      }

      const { data: updatedFlag, error } = await supabase
        .from('audit_flags')
        .update({
          status,
          resolved_at: new Date().toISOString(),
        })
        .eq('id', flagId)
        .select('id')
        .maybeSingle()

      if (error) {
        throw new Error(error.message)
      }

      if (!updatedFlag) throw new Error('Audit flag is no longer available to update.')

      setFlags((current) =>
        current.map((flag) =>
          flag.id === flagId
            ? {
                ...flag,
                status,
                resolved_at: new Date().toISOString(),
              }
            : flag
        )
      )
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `Unable to update flag: ${error.message}`
          : 'Unable to update flag.'
      )
    }
  }

  const lineLookup = useMemo(() => {
    return new Map(statementLines.map((line) => [line.id, line]))
  }, [statementLines])

  const openFlags = flags.filter((flag) => flag.status === 'open')

  const highCount = openFlags.filter(
    (flag) => flag.severity === 'high'
  ).length

  const mediumCount = openFlags.filter(
    (flag) => flag.severity === 'medium'
  ).length

  const lowCount = openFlags.filter(
    (flag) => flag.severity === 'low'
  ).length

  const visibleFlags = openFlags.filter((flag) => {
    if (filter === 'all') return true
    return flag.severity === filter
  })

  if (loading) {
    return (
      <main className="min-h-screen bg-[#050507] text-white">
        <div className="flex min-h-screen items-center justify-center">
          <p className="text-zinc-400">Loading audit intelligence...</p>
        </div>
      </main>
    )
  }

  if (!allowed) {
    return (
      <main className="min-h-screen bg-[#050507] p-8 text-white">
        <p>{message || 'Audit monitoring is available on Pro and Teams.'}</p>
        <Link href="/pricing" className="text-purple-300">Compare plans</Link>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-[#050507] text-white">
      <div className="mx-auto max-w-[1500px] px-6 py-10">
        <div className="mb-10 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-sm uppercase tracking-[0.28em] text-purple-300/70">
              Audit intelligence
            </p>

            <h1 className="mt-3 text-4xl font-semibold tracking-tight md:text-5xl">
              Royalty issues requiring attention
            </h1>

            <p className="mt-4 max-w-3xl text-zinc-400">
              Royelle analyzes imported royalty statements for missing
              metadata, unusual payment activity, and potential royalty
              discrepancies.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <Link
              href="/dashboard"
              className="rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-3 text-sm font-medium transition hover:bg-white/[0.06]"
            >
              Back to dashboard
            </Link>

            <button
              type="button"
              onClick={runAudit}
              disabled={runningAudit}
              className="rounded-2xl bg-gradient-to-r from-purple-600 to-fuchsia-600 px-6 py-3 text-sm font-semibold text-white shadow-[0_0_25px_rgba(168,85,247,0.25)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runningAudit ? 'Analyzing...' : 'Run audit'}
            </button>
          </div>
        </div>

        {message ? (
          <div className="mb-7 rounded-2xl border border-purple-500/20 bg-purple-500/[0.07] px-5 py-4 text-sm text-purple-100">
            {message}
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
            <p className="text-xs uppercase tracking-[0.25em] text-zinc-500">
              Open issues
            </p>

            <p className="mt-4 text-4xl font-semibold">
              {openFlags.length.toLocaleString()}
            </p>
          </div>

          <div className="rounded-3xl border border-red-500/15 bg-red-500/[0.04] p-6">
            <p className="text-xs uppercase tracking-[0.25em] text-red-300/60">
              High
            </p>

            <p className="mt-4 text-4xl font-semibold text-red-200">
              {highCount.toLocaleString()}
            </p>
          </div>

          <div className="rounded-3xl border border-amber-500/15 bg-amber-500/[0.04] p-6">
            <p className="text-xs uppercase tracking-[0.25em] text-amber-300/60">
              Medium
            </p>

            <p className="mt-4 text-4xl font-semibold text-amber-200">
              {mediumCount.toLocaleString()}
            </p>
          </div>

          <div className="rounded-3xl border border-purple-500/15 bg-purple-500/[0.04] p-6">
            <p className="text-xs uppercase tracking-[0.25em] text-purple-300/60">
              Low
            </p>

            <p className="mt-4 text-4xl font-semibold text-purple-200">
              {lowCount.toLocaleString()}
            </p>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap gap-2">
          {(['all', 'high', 'medium', 'low'] as FilterType[]).map(
            (item) => (
              <button
                key={item}
                type="button"
                onClick={() => setFilter(item)}
                className={`rounded-full px-5 py-2 text-sm font-medium capitalize transition ${
                  filter === item
                    ? 'bg-purple-600 text-white'
                    : 'border border-white/10 bg-white/[0.03] text-zinc-400 hover:text-white'
                }`}
              >
                {item}
              </button>
            )
          )}
        </div>

        <section className="mt-7 rounded-3xl border border-white/10 bg-[#0b0b0e] p-6 md:p-8">
          <div className="mb-7 flex items-center justify-between">
            <div>
              <h2 className="text-2xl font-semibold">
                Detected issues
              </h2>

              <p className="mt-2 text-sm text-zinc-500">
                {statementLines.length.toLocaleString()} royalty rows
                available for analysis.
              </p>
            </div>

            <div className="h-3 w-3 rounded-full bg-purple-400 shadow-[0_0_15px_rgba(168,85,247,0.9)]" />
          </div>

          {!visibleFlags.length ? (
            <div className="rounded-3xl border border-dashed border-white/10 bg-black/30 px-6 py-16 text-center">
              <p className="text-lg font-medium text-white">
                No open audit flags
              </p>

              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-zinc-500">
                Run an audit to analyze your imported royalty data.
                Potential issues will appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleFlags.map((flag) => {
                const line = flag.statement_line_id
                  ? lineLookup.get(flag.statement_line_id)
                  : undefined

                return (
                  <article
                    key={flag.id}
                    className="rounded-3xl border border-white/10 bg-gradient-to-b from-white/[0.035] to-transparent p-6"
                  >
                    <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                      <div className="min-w-0">
                        <span
                          className={`inline-flex rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${severityClasses(
                            flag.severity
                          )}`}
                        >
                          {flag.severity}
                        </span>

                        <h3 className="mt-4 text-xl font-semibold">
                          {flag.title}
                        </h3>

                        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-sm text-zinc-500">
                          <span className="font-medium text-zinc-300">
                            {line?.work_title || 'Unknown work'}
                          </span>

                          {line?.platform ? (
                            <>
                              <span>•</span>
                              <span>{line.platform}</span>
                            </>
                          ) : null}

                          {line?.original_filename ? (
                            <>
                              <span>•</span>
                              <span>{line.original_filename}</span>
                            </>
                          ) : null}
                        </div>

                        {flag.description ? (
                          <p className="mt-4 max-w-4xl text-sm leading-6 text-zinc-400">
                            {flag.description}
                          </p>
                        ) : null}

                        <div className="mt-5 grid gap-3 sm:grid-cols-2">
                          <div className="rounded-2xl border border-white/[0.06] bg-black/30 p-4">
                            <p className="text-[10px] uppercase tracking-[0.22em] text-zinc-600">
                              Expected
                            </p>

                            <p className="mt-2 text-sm text-zinc-300">
                              {flag.expected_value || '—'}
                            </p>
                          </div>

                          <div className="rounded-2xl border border-white/[0.06] bg-black/30 p-4">
                            <p className="text-[10px] uppercase tracking-[0.22em] text-zinc-600">
                              Actual
                            </p>

                            <p className="mt-2 text-sm text-white">
                              {flag.actual_value || '—'}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateFlagStatus(flag.id, 'resolved')
                          }
                          className="rounded-xl border border-purple-500/25 bg-purple-500/10 px-4 py-2 text-sm font-medium text-purple-200 transition hover:bg-purple-500/20"
                        >
                          Resolve
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            updateFlagStatus(flag.id, 'dismissed')
                          }
                          className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-sm font-medium text-zinc-400 transition hover:bg-white/[0.07] hover:text-white"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}