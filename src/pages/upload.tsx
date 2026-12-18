import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/router'
import Papa from 'papaparse'
import { createClient } from '@/lib/supabase/client'
import { hasFeature } from '@/lib/feature-permissions'

type CsvRow = Record<string, string>

type StatementLineInsert = {
  user_id: string
  provider: string
  original_filename: string

  work_title: string | null
  artist: string | null
  writer: string | null
  composers: string | null

  platform: string | null
  royalty_type: string | null
  territory: string | null
  society: string | null

  units: number

  amount_received: number
  contractual_rate: number | null
  royalty_amount: number

  isrc: string | null
  iswc: string | null
  catalog_number: string | null
  song_code: string | null

  start_date: string | null
  end_date: string | null
  statement_period: string | null

  payee_name: string | null
  extra_info: string | null

  source_row_number: number
}

function normalizeHeader(value: string) {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
}

function getValue(row: CsvRow, possibleKeys: string[]) {
  const normalizedKeys = possibleKeys.map(normalizeHeader)

  for (const column of Object.keys(row)) {
    if (normalizedKeys.includes(normalizeHeader(column))) {
      const value = row[column]

      if (value !== undefined && value !== null) {
        return String(value).trim()
      }
    }
  }

  return ''
}

function parseText(value: string | undefined): string | null {
  const cleaned = value?.trim()
  return cleaned ? cleaned : null
}

function parseNumber(value: string | undefined): number {
  if (!value?.trim()) {
    return 0
  }

  const cleaned = value
    .replace(/[$,%]/g, '')
    .replace(/\(([^)]+)\)/, '-$1')
    .trim()

  const parsed = Number(cleaned)

  return Number.isFinite(parsed) ? parsed : 0
}

function parseNullableNumber(
  value: string | undefined
): number | null {
  if (!value?.trim()) {
    return null
  }

  const cleaned = value
    .replace(/[$,%]/g, '')
    .replace(/\(([^)]+)\)/, '-$1')
    .trim()

  const parsed = Number(cleaned)

  return Number.isFinite(parsed) ? parsed : null
}

function parseDate(value: string | undefined): string | null {
  const cleaned = value?.trim()

  if (!cleaned) {
    return null
  }

  const parsed = new Date(cleaned)

  if (Number.isNaN(parsed.getTime())) {
    return null
  }

  return parsed.toISOString().split('T')[0]
}

function isSongtrustCsv(fields: string[]) {
  const normalizedFields = fields.map(normalizeHeader)

  const identifyingFields = [
    'song_name',
    'source',
    'amount_received',
    'contractual_rate',
    'amount',
  ]

  return identifyingFields.every((field) =>
    normalizedFields.includes(field)
  )
}

function normalizeSongtrustRow(
  row: CsvRow,
  userId: string,
  filename: string,
  rowNumber: number
): StatementLineInsert {
  return {
    user_id: userId,
    provider: 'songtrust',
    original_filename: filename,

    work_title: parseText(
      getValue(row, ['song_name', 'song name'])
    ),

    artist: parseText(
      getValue(row, [
        'artist',
        'artist_name',
        'recording_artist',
      ])
    ),

    writer: parseText(
      getValue(row, ['writer'])
    ),

    composers: parseText(
      getValue(row, ['composers'])
    ),

    platform: parseText(
      getValue(row, ['source'])
    ),

    royalty_type: parseText(
      getValue(row, ['royalty_type'])
    ),

    territory: parseText(
      getValue(row, ['territory'])
    ),

    society: parseText(
      getValue(row, ['society'])
    ),

    units: parseNumber(
      getValue(row, ['units'])
    ),

    amount_received: parseNumber(
      getValue(row, ['amount_received'])
    ),

    contractual_rate: parseNullableNumber(
      getValue(row, ['contractual_rate'])
    ),

    royalty_amount: parseNumber(
      getValue(row, ['amount'])
    ),

    isrc: parseText(
      getValue(row, ['isrc'])
    ),

    iswc: parseText(
      getValue(row, ['iswc'])
    ),

    catalog_number: parseText(
      getValue(row, ['catalog_number'])
    ),

    song_code: parseText(
      getValue(row, ['song_code'])
    ),

    start_date: parseDate(
      getValue(row, ['start_date'])
    ),

    end_date: parseDate(
      getValue(row, ['end_date'])
    ),

    statement_period: parseText(
      getValue(row, ['period'])
    ),

    payee_name: parseText(
      getValue(row, ['client_name'])
    ),

    extra_info: parseText(
      getValue(row, ['extra_info'])
    ),

    source_row_number: rowNumber,
  }
}

function hasUsableData(row: StatementLineInsert) {
  return Boolean(
    row.work_title ||
      row.platform ||
      row.isrc ||
      row.iswc ||
      row.units !== 0 ||
      row.amount_received !== 0 ||
      row.royalty_amount !== 0
  )
}

export default function UploadPage() {
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])

  const [file, setFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [previewCount, setPreviewCount] = useState(0)

  const [canUpload, setCanUpload] = useState(false)
  const [checkingPlan, setCheckingPlan] = useState(true)

  useEffect(() => {
    let active = true
    async function verifyUploadAccess() {
      try {
        const { data: { user }, error } = await supabase.auth.getUser()
        if (!active) return
        if (error || !user) {
          await router.replace('/login')
          return
        }
        const allowed = await hasFeature(supabase, 'statementImport')
        if (!active) return
        if (!allowed) {
          await router.replace('/pricing')
          return
        }
        setCanUpload(true)
      } catch {
        if (active) setMessage('Could not verify your plan. Please reload and try again.')
      } finally {
        if (active) setCheckingPlan(false)
      }
    }
    void verifyUploadAccess()
    return () => { active = false }
  }, [router, supabase])

  const handleUpload = async () => {
    if (!canUpload) return
    if (!file) {
      setMessage('Please choose a CSV file first.')
      return
    }

    if (!file.name.toLowerCase().endsWith('.csv')) {
      setMessage('Please select a valid CSV file.')
      return
    }

    setLoading(true)
    setMessage('Checking your account…')
    setPreviewCount(0)

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser()

    if (userError || !user) {
      setMessage(
        'You must be signed in before importing a royalty statement.'
      )
      setLoading(false)
      return
    }

    try {
      if (!(await hasFeature(supabase, 'statementImport'))) {
        setMessage('An active Royelle plan is required to import a statement.')
        setLoading(false)
        await router.replace('/pricing')
        return
      }
    } catch {
      setMessage('Could not verify your plan. Please retry before uploading.')
      setLoading(false)
      return
    }

    setMessage('Reading Songtrust statement…')

    Papa.parse<CsvRow>(file, {
      header: true,
      skipEmptyLines: 'greedy',

      transformHeader: (header) =>
        normalizeHeader(header),

      complete: async (results) => {
        try {
          const rows = results.data ?? []
          const fields = results.meta.fields ?? []

          if (!rows.length) {
            throw new Error('No rows were found in the CSV.')
          }

          if (!isSongtrustCsv(fields)) {
            throw new Error(
              'This CSV does not appear to be a supported Songtrust royalty export.'
            )
          }

          if (results.errors.length > 0) {
            console.warn(
              'CSV parsing warnings:',
              results.errors
            )
          }

          setMessage(
            `Mapping ${rows.length} Songtrust rows…`
          )

          const mappedRows = rows
            .map((row, index) =>
              normalizeSongtrustRow(
                row,
                user.id,
                file.name,
                index + 2
              )
            )
            .filter(hasUsableData)

          if (!mappedRows.length) {
            throw new Error(
              'No usable royalty rows were found in the Songtrust statement.'
            )
          }

          const batchSize = 250
          let importedCount = 0

          for (
            let index = 0;
            index < mappedRows.length;
            index += batchSize
          ) {
            const batch = mappedRows.slice(
              index,
              index + batchSize
            )

            setMessage(
              `Importing ${Math.min(
                importedCount + batch.length,
                mappedRows.length
              )} of ${mappedRows.length} rows…`
            )

            const { error } = await supabase
              .from('statement_lines')
              .insert(batch)

            if (error) {
              throw new Error(error.message)
            }

            importedCount += batch.length
          }

          setPreviewCount(importedCount)
          setMessage(
            `Success. Imported ${importedCount} Songtrust royalty rows.`
          )
        } catch (error) {
          const errorMessage =
            error instanceof Error
              ? error.message
              : 'Unexpected upload error.'

          setMessage(`Upload failed: ${errorMessage}`)
        } finally {
          setLoading(false)
        }
      },

      error: (error) => {
        setMessage(`CSV parse error: ${error.message}`)
        setLoading(false)
      },
    })
  }

  const clearUpload = () => {
    setFile(null)
    setMessage('')
    setPreviewCount(0)
  }

  if (!canUpload) {
    return (
      <main className="min-h-screen bg-black p-8 text-white">
        <p>{checkingPlan ? 'Checking import access…' : message || 'An active plan is required.'}</p>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-5xl px-6 py-10">
        <div className="mb-8 flex items-center justify-between gap-6">
          <div>
            <p className="text-sm uppercase tracking-[0.25em] text-zinc-500">
              Statements
            </p>

            <h1 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">
              Import statement
            </h1>

            <p className="mt-3 max-w-2xl text-sm text-zinc-400">
              Upload a Songtrust royalty statement to import
              works, sources, units, territories, and earnings.
            </p>
          </div>

          <button
            type="button"
            onClick={() => router.push('/dashboard')}
            className="rounded-full border border-zinc-700 px-4 py-2 text-sm font-medium transition hover:bg-zinc-900"
          >
            Back to dashboard
          </button>
        </div>

        <section className="rounded-3xl border border-zinc-800 bg-zinc-950/90 p-8">
          <div className="rounded-2xl border border-dashed border-zinc-700 bg-black/30 p-8">
            <label
              htmlFor="royalty-statement"
              className="block text-sm font-medium"
            >
              Select Songtrust CSV
            </label>

            <input
              id="royalty-statement"
              type="file"
              accept=".csv,text/csv"
              disabled={loading}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null)
                setMessage('')
                setPreviewCount(0)
              }}
              className="mt-4 block w-full rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3 text-sm text-zinc-300"
            />

            {file && (
              <p className="mt-3 text-sm text-zinc-400">
                Selected file:{' '}
                <span className="text-white">{file.name}</span>
              </p>
            )}

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleUpload}
                disabled={loading || !file}
                className="rounded-xl bg-purple-600 px-5 py-3 text-sm font-medium transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading
                  ? 'Importing…'
                  : 'Import statement'}
              </button>

              <button
                type="button"
                onClick={clearUpload}
                disabled={loading}
                className="rounded-xl border border-zinc-700 px-5 py-3 text-sm font-medium transition hover:bg-zinc-900 disabled:opacity-50"
              >
                Clear
              </button>
            </div>

            {message && (
              <div
                aria-live="polite"
                className="mt-6 rounded-2xl border border-zinc-800 bg-black/40 px-4 py-3 text-sm text-zinc-300"
              >
                {message}
              </div>
            )}
          </div>
        </section>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <section className="rounded-2xl border border-zinc-800 bg-zinc-950/90 p-6">
            <h2 className="text-lg font-semibold">
              Supported provider
            </h2>

            <p className="mt-3 text-sm text-zinc-400">
              Songtrust royalty CSV exports are currently
              supported. Additional providers can be added through
              provider-specific import adapters.
            </p>

            <div className="mt-4 space-y-2 text-sm text-zinc-300">
              <p>Song: song_name</p>
              <p>Source: source</p>
              <p>Royalty type: royalty_type</p>
              <p>Territory: territory</p>
              <p>Collected amount: amount_received</p>
              <p>Your royalty: amount</p>
              <p>Usage: units</p>
            </div>
          </section>

          <section className="rounded-2xl border border-zinc-800 bg-zinc-950/90 p-6">
            <h2 className="text-lg font-semibold">
              Import summary
            </h2>

            <p className="mt-3 text-sm text-zinc-400">
              Rows imported during the most recent upload:
            </p>

            <p className="mt-4 text-4xl font-semibold">
              {previewCount}
            </p>
          </section>
        </div>
      </div>
    </main>
  )
}
