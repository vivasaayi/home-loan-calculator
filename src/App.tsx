import { Fragment, startTransition, useDeferredValue, useEffect, useState, type MouseEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import './App.css'

type Assumptions = {
  purchasePrice: number
  downPayment: number
  loanTermYears: number
  pmiAnnualRate: number
  targetDownPaymentPercent: number
  propertyTaxAnnual: number
  homeownersInsuranceAnnual: number
  hoaMonthly: number
  utilitiesMonthly: number
  otherMonthly: number
}

type LenderInput = {
  id: string
  name: string
  annualRate: number
  estimatedFees: number
}

type ValueFormat = 'currency' | 'percentage' | 'wholeNumber'

type ComparisonRow = {
  key: string
  label: string
  section: string
  format: ValueFormat
  values: number[]
}

type PayoffPoint = {
  month: number
  balance: number
  cumulativePrincipalPaid: number
  cumulativeInterestPaid: number
}

type PayoffScenario = {
  extraMonthlyPayment: number
  monthsToPayoff: number
  totalInterest: number
  points: PayoffPoint[]
}

type InvestmentPoint = {
  month: number
  balance: number
  totalContributed: number
  earnings: number
}

type InvestmentScenario = {
  monthlyContribution: number
  months: number
  finalBalance: number
  totalContributed: number
  earnings: number
  points: InvestmentPoint[]
}

type LenderChart = {
  lenderId: string
  lenderName: string
  annualRate: number
  monthlyPrincipalInterest: number
  upfrontStockInvestment: number
  scenarios: PayoffScenario[]
  stockScenarios: InvestmentScenario[]
}

type RateSensitivityPoint = {
  annualRate: number
  monthlyPrincipalInterest: number
  totalInterest: number
}

type ComparisonResponse = {
  lenders: LenderInput[]
  rows: ComparisonRow[]
  charts: LenderChart[]
  rateSensitivity: RateSensitivityPoint[]
}

type CalculatorSnapshot = {
  version: number
  assumptions: Assumptions
  lenders: LenderInput[]
  extraPayments: number[]
  interestRates: number[]
}

type FileStatus = {
  tone: 'success' | 'error'
  message: string
}

type AppTab = 'assumptions' | 'lenders' | 'comparison' | 'charts' | 'rateSensitivity'
type ChartMode = 'balance' | 'cumulativePrincipal' | 'cumulativeInterest'

type ChartHover = {
  lenderId: string
  month: number
}

const investmentGoalDownPaymentPercent = 20
const defaultInterestRates = [4.5, 5, 5.5, 6, 6.5, 7]

const defaultAssumptions: Assumptions = {
  purchasePrice: 475000,
  downPayment: 95000,
  loanTermYears: 30,
  pmiAnnualRate: 0.55,
  targetDownPaymentPercent: investmentGoalDownPaymentPercent,
  propertyTaxAnnual: 7200,
  homeownersInsuranceAnnual: 1800,
  hoaMonthly: 240,
  utilitiesMonthly: 320,
  otherMonthly: 125,
}

const defaultLenders: LenderInput[] = [
  {
    id: 'lender-1',
    name: 'Neighborhood Credit Union',
    annualRate: 6.15,
    estimatedFees: 1800,
  },
  {
    id: 'lender-2',
    name: 'Metro Bank',
    annualRate: 6.38,
    estimatedFees: 1350,
  },
  {
    id: 'lender-3',
    name: 'Online Direct',
    annualRate: 6.02,
    estimatedFees: 2450,
  },
]

const appTabs: Array<{ id: AppTab; label: string; copy: string }> = [
  {
    id: 'assumptions',
    label: 'Property assumptions',
    copy: 'Purchase price, taxes, insurance, HOA, utilities, and shared cost inputs.',
  },
  {
    id: 'lenders',
    label: 'Lender columns',
    copy: 'Maintain lender names, rates, and fees before you compare them.',
  },
  {
    id: 'comparison',
    label: 'Comparison table',
    copy: 'Review monthly components and year-by-year principal and interest.',
  },
  {
    id: 'charts',
    label: 'Charts',
    copy: 'Visualize payoff speed at the scheduled payment and with extra monthly principal.',
  },
  {
    id: 'rateSensitivity',
    label: 'Rate sensitivity',
    copy: 'See how a list of rates changes total lifetime interest for the same down payment.',
  },
]

const scenarioFields: Array<{
  key: keyof Assumptions
  label: string
  step: number
  min: number
}> = [
  { key: 'purchasePrice', label: 'Purchase price', step: 1000, min: 0 },
  { key: 'downPayment', label: 'Down payment', step: 1000, min: 0 },
  { key: 'loanTermYears', label: 'Loan term (years)', step: 1, min: 1 },
  { key: 'pmiAnnualRate', label: 'PMI annual rate (%)', step: 0.01, min: 0 },
  { key: 'propertyTaxAnnual', label: 'Property tax per year', step: 100, min: 0 },
  {
    key: 'homeownersInsuranceAnnual',
    label: 'Homeowners insurance per year',
    step: 100,
    min: 0,
  },
  { key: 'hoaMonthly', label: 'HOA per month', step: 25, min: 0 },
  { key: 'utilitiesMonthly', label: 'Utilities per month', step: 25, min: 0 },
  { key: 'otherMonthly', label: 'Other monthly costs', step: 25, min: 0 },
]

const chartColors = ['#1f5e66', '#d0912f', '#5a73b7', '#a34b39']
const defaultExtraPayments = [100, 300, 500]
const chartView = {
  width: 760,
  height: 400,
  paddingX: 32,
  paddingY: 24,
}
const chartModeOptions: Array<{ id: ChartMode; label: string }> = [
  { id: 'balance', label: 'Remaining balance' },
  { id: 'cumulativePrincipal', label: 'Cumulative principal paid' },
  { id: 'cumulativeInterest', label: 'Cumulative interest paid' },
]

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const wholeNumberFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
})

function createLender(nextIndex: number): LenderInput {
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `lender-${nextIndex}`,
    name: `Lender ${nextIndex}`,
    annualRate: 6.25,
    estimatedFees: 1500,
  }
}

function parseCurrencyLikeInput(value: string): number {
  const parsed = Number(value)

  if (!Number.isFinite(parsed)) {
    return 0
  }

  return Math.max(0, parsed)
}

function parseLoanTerm(value: string): number {
  const parsed = Number(value)

  if (!Number.isFinite(parsed)) {
    return 1
  }

  return Math.max(1, Math.round(parsed))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function sanitizeNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)

  if (!Number.isFinite(parsed)) {
    return fallback
  }

  return Math.max(0, parsed)
}

function sanitizeInteger(value: unknown, fallback = 1): number {
  const parsed = typeof value === 'number' ? value : Number(value)

  if (!Number.isFinite(parsed)) {
    return fallback
  }

  return Math.max(1, Math.round(parsed))
}

function sanitizeAssumptions(value: unknown): Assumptions {
  const source = isRecord(value) ? value : {}

  return {
    purchasePrice: sanitizeNumber(source.purchasePrice, defaultAssumptions.purchasePrice),
    downPayment: sanitizeNumber(source.downPayment, defaultAssumptions.downPayment),
    loanTermYears: sanitizeInteger(source.loanTermYears, defaultAssumptions.loanTermYears),
    pmiAnnualRate: sanitizeNumber(source.pmiAnnualRate, defaultAssumptions.pmiAnnualRate),
    targetDownPaymentPercent: investmentGoalDownPaymentPercent,
    propertyTaxAnnual: sanitizeNumber(
      source.propertyTaxAnnual,
      defaultAssumptions.propertyTaxAnnual,
    ),
    homeownersInsuranceAnnual: sanitizeNumber(
      source.homeownersInsuranceAnnual,
      defaultAssumptions.homeownersInsuranceAnnual,
    ),
    hoaMonthly: sanitizeNumber(source.hoaMonthly, defaultAssumptions.hoaMonthly),
    utilitiesMonthly: sanitizeNumber(source.utilitiesMonthly, defaultAssumptions.utilitiesMonthly),
    otherMonthly: sanitizeNumber(source.otherMonthly, defaultAssumptions.otherMonthly),
  }
}

function sanitizeLenders(value: unknown): LenderInput[] {
  if (!Array.isArray(value)) {
    return defaultLenders
  }

  const sanitized = value.map((entry, index) => {
    const source = isRecord(entry) ? entry : {}
    const fallback = createLender(index + 1)
    const nextName = typeof source.name === 'string' ? source.name.trim() : ''
    const nextId = typeof source.id === 'string' && source.id.trim() ? source.id : fallback.id

    return {
      id: nextId,
      name: nextName || fallback.name,
      annualRate: sanitizeNumber(source.annualRate, fallback.annualRate),
      estimatedFees: sanitizeNumber(source.estimatedFees, fallback.estimatedFees),
    }
  })

  return sanitized.length ? sanitized : [createLender(1)]
}

function sanitizeExtraPayments(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return defaultExtraPayments
  }

  const sanitized: number[] = []

  value.forEach((entry) => {
    const nextAmount = sanitizeNumber(entry, 0)

    if (nextAmount <= 0) {
      return
    }

    if (!sanitized.some((existing) => Math.abs(existing - nextAmount) < 0.005)) {
      sanitized.push(nextAmount)
    }
  })

  return sanitized
}

function sanitizeInterestRates(value: unknown): number[] {
  const entries = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,]+/)
      : []
  const sanitized: number[] = []

  entries.forEach((entry) => {
    const nextRate = sanitizeNumber(entry, 0)

    if (nextRate <= 0) {
      return
    }

    if (!sanitized.some((existing) => Math.abs(existing - nextRate) < 0.000_1)) {
      sanitized.push(nextRate)
    }
  })

  sanitized.sort((left, right) => left - right)

  return sanitized.length ? sanitized : defaultInterestRates
}

function formatInterestRatesInput(rates: number[]): string {
  return rates
    .map((rate) => rate.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1'))
    .join(', ')
}

function normalizeSnapshot(value: unknown): CalculatorSnapshot | null {
  if (!isRecord(value) || !('assumptions' in value) || !('lenders' in value)) {
    return null
  }

  return {
    version: sanitizeInteger(value.version, 1),
    assumptions: sanitizeAssumptions(value.assumptions),
    lenders: sanitizeLenders(value.lenders),
    extraPayments:
      'extraPayments' in value ? sanitizeExtraPayments(value.extraPayments) : defaultExtraPayments,
    interestRates:
      'interestRates' in value ? sanitizeInterestRates(value.interestRates) : defaultInterestRates,
  }
}

function formatValue(value: number, format: ValueFormat): string {
  if (format === 'currency') {
    return currencyFormatter.format(value)
  }

  if (format === 'percentage') {
    return `${value.toFixed(2)}%`
  }

  return wholeNumberFormatter.format(value)
}

function formatDuration(months: number): string {
  const years = Math.floor(months / 12)
  const remainingMonths = months % 12

  return `${years}y ${remainingMonths}m`
}

function formatExtraPayment(extraMonthlyPayment: number): string {
  if (extraMonthlyPayment === 0) {
    return 'Scheduled payment'
  }

  return `+${currencyFormatter.format(extraMonthlyPayment)}/mo`
}

function calculateTargetInvestmentGap(assumptions: Assumptions): {
  actualDownPaymentPercent: number
  targetGapPercent: number
  targetGapAmount: number
} {
  const actualDownPaymentPercent =
    assumptions.purchasePrice > 0 ? (assumptions.downPayment / assumptions.purchasePrice) * 100 : 0
  const targetGapPercent = Math.max(
    investmentGoalDownPaymentPercent - actualDownPaymentPercent,
    0,
  )
  const targetGapAmount = Math.max(
    (assumptions.purchasePrice * investmentGoalDownPaymentPercent) / 100 - assumptions.downPayment,
    0,
  )

  return {
    actualDownPaymentPercent,
    targetGapPercent,
    targetGapAmount,
  }
}

function findLowestIndex(values: number[]): number {
  if (!values.length) {
    return -1
  }

  let lowestIndex = 0

  for (let index = 1; index < values.length; index += 1) {
    if (values[index] < values[lowestIndex]) {
      lowestIndex = index
    }
  }

  return lowestIndex
}

function getChartMetricLabel(mode: ChartMode): string {
  if (mode === 'cumulativePrincipal') {
    return 'Cumulative principal paid'
  }

  if (mode === 'cumulativeInterest') {
    return 'Cumulative interest paid'
  }

  return 'Remaining balance'
}

function getChartValue(point: PayoffPoint, mode: ChartMode): number {
  if (mode === 'cumulativePrincipal') {
    return point.cumulativePrincipalPaid
  }

  if (mode === 'cumulativeInterest') {
    return point.cumulativeInterestPaid
  }

  return point.balance
}

function createChartX(month: number, maxMonth: number): number {
  const usableWidth = chartView.width - chartView.paddingX * 2
  const monthDivisor = maxMonth > 0 ? maxMonth : 1

  return chartView.paddingX + (month / monthDivisor) * usableWidth
}

function createChartY(value: number, maxValue: number): number {
  const usableHeight = chartView.height - chartView.paddingY * 2
  const valueDivisor = maxValue > 0 ? maxValue : 1

  return chartView.paddingY + (1 - value / valueDivisor) * usableHeight
}

function createChartPath(
  points: PayoffPoint[],
  maxMonth: number,
  maxValue: number,
  mode: ChartMode,
): string {
  if (!points.length) {
    return ''
  }

  return points
    .map((point, index) => {
      const x = createChartX(point.month, maxMonth)
      const y = createChartY(getChartValue(point, mode), maxValue)

      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`
    })
    .join(' ')
}

function findPointForMonth(points: PayoffPoint[], month: number): PayoffPoint {
  return points[Math.min(month, points.length - 1)]
}

function describeHoveredValue(
  mode: ChartMode,
  point: PayoffPoint,
  hoveredMonth: number,
  monthsToPayoff: number,
): string {
  if (mode === 'balance' && hoveredMonth > monthsToPayoff && point.balance < 0.01) {
    return 'Paid off'
  }

  return currencyFormatter.format(getChartValue(point, mode))
}

function createInvestmentChartPath(
  points: InvestmentPoint[],
  maxMonth: number,
  maxValue: number,
): string {
  if (!points.length) {
    return ''
  }

  return points
    .map((point, index) => {
      const x = createChartX(point.month, maxMonth)
      const y = createChartY(point.balance, maxValue)

      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`
    })
    .join(' ')
}

function createRateChartX(rate: number, minRate: number, maxRate: number): number {
  const usableWidth = chartView.width - chartView.paddingX * 2
  const rateDivisor = maxRate > minRate ? maxRate - minRate : 1

  return chartView.paddingX + ((rate - minRate) / rateDivisor) * usableWidth
}

function createRateChartPath(
  points: RateSensitivityPoint[],
  minRate: number,
  maxRate: number,
  maxInterest: number,
): string {
  if (!points.length) {
    return ''
  }

  return points
    .map((point, index) => {
      const x = createRateChartX(point.annualRate, minRate, maxRate)
      const y = createChartY(point.totalInterest, maxInterest)

      return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`
    })
    .join(' ')
}

function findInvestmentPointForMonth(points: InvestmentPoint[], month: number): InvestmentPoint {
  return points[Math.min(month, points.length - 1)]
}

function App() {
  const [assumptions, setAssumptions] = useState(defaultAssumptions)
  const [lenders, setLenders] = useState(defaultLenders)
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null)
  const [errorMessage, setErrorMessage] = useState('')
  const [isCalculating, setIsCalculating] = useState(true)
  const [fileStatus, setFileStatus] = useState<FileStatus | null>(null)
  const [activeTab, setActiveTab] = useState<AppTab>('assumptions')
  const [extraPayments, setExtraPayments] = useState(defaultExtraPayments)
  const [interestRateInput, setInterestRateInput] = useState(
    formatInterestRatesInput(defaultInterestRates),
  )
  const [chartMode, setChartMode] = useState<ChartMode>('balance')
  const [chartHover, setChartHover] = useState<ChartHover | null>(null)

  const deferredAssumptions = useDeferredValue(assumptions)
  const deferredLenders = useDeferredValue(lenders)
  const deferredExtraPayments = useDeferredValue(extraPayments)
  const deferredInterestRateInput = useDeferredValue(interestRateInput)

  useEffect(() => {
    let cancelled = false

    setIsCalculating(true)

    void invoke<ComparisonResponse>('calculate_comparison', {
      request: {
        assumptions: deferredAssumptions,
        lenders: deferredLenders,
        extraPayments: deferredExtraPayments,
        interestRates: sanitizeInterestRates(deferredInterestRateInput),
      },
    })
      .then((nextComparison) => {
        if (cancelled) {
          return
        }

        setErrorMessage('')

        startTransition(() => {
          setComparison(nextComparison)
        })
      })
      .catch((error) => {
        if (cancelled) {
          return
        }

        setErrorMessage(
          error instanceof Error ? error.message : 'Unable to reach the Rust calculation engine.',
        )
      })
      .finally(() => {
        if (!cancelled) {
          setIsCalculating(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [deferredAssumptions, deferredExtraPayments, deferredInterestRateInput, deferredLenders])

  function updateAssumption(key: keyof Assumptions, value: string) {
    setAssumptions((current) => ({
      ...current,
      [key]: key === 'loanTermYears' ? parseLoanTerm(value) : parseCurrencyLikeInput(value),
    }))
  }

  function updateLender(id: string, key: 'name' | 'annualRate' | 'estimatedFees', value: string) {
    setLenders((current) =>
      current.map((lender) => {
        if (lender.id !== id) {
          return lender
        }

        if (key === 'name') {
          return {
            ...lender,
            name: value,
          }
        }

        if (key === 'annualRate') {
          return {
            ...lender,
            annualRate: parseCurrencyLikeInput(value),
          }
        }

        return {
          ...lender,
          estimatedFees: parseCurrencyLikeInput(value),
        }
      }),
    )
  }

  function addLender() {
    setLenders((current) => [...current, createLender(current.length + 1)])
  }

  function removeLender(id: string) {
    setLenders((current) => {
      if (current.length === 1) {
        return current
      }

      return current.filter((lender) => lender.id !== id)
    })
  }

  function updateExtraPayment(index: number, value: string) {
    setExtraPayments((current) =>
      current.map((payment, paymentIndex) =>
        paymentIndex === index ? parseCurrencyLikeInput(value) : payment,
      ),
    )
  }

  function addExtraPayment() {
    setExtraPayments((current) => [...current, current.at(-1) ?? 100])
  }

  function removeExtraPayment(index: number) {
    setExtraPayments((current) => current.filter((_, paymentIndex) => paymentIndex !== index))
  }

  function handleChartMouseMove(
    event: MouseEvent<SVGSVGElement>,
    lenderId: string,
    maxMonth: number,
  ) {
    const rect = event.currentTarget.getBoundingClientRect()

    if (rect.width <= 0) {
      return
    }

    const relativeX = ((event.clientX - rect.left) / rect.width) * chartView.width
    const clampedX = Math.min(
      chartView.width - chartView.paddingX,
      Math.max(chartView.paddingX, relativeX),
    )
    const usableWidth = chartView.width - chartView.paddingX * 2
    const month = Math.round(((clampedX - chartView.paddingX) / usableWidth) * maxMonth)

    setChartHover({ lenderId, month: Math.max(0, Math.min(maxMonth, month)) })
  }

  async function saveSnapshot() {
    try {
      const destination = await saveDialog({
        title: 'Save comparison data',
        defaultPath: 'loan-comparison.json',
        filters: [
          {
            name: 'JSON',
            extensions: ['json'],
          },
        ],
      })

      if (!destination) {
        return
      }

      const snapshot: CalculatorSnapshot = {
        version: 4,
        assumptions,
        lenders,
        extraPayments,
        interestRates: sanitizeInterestRates(interestRateInput),
      }

      await writeTextFile(destination, `${JSON.stringify(snapshot, null, 2)}\n`)

      setFileStatus({
        tone: 'success',
        message: `Saved ${lenders.length} lender columns to JSON.`,
      })
    } catch (error) {
      setFileStatus({
        tone: 'error',
        message:
          error instanceof Error ? error.message : 'Unable to save the comparison snapshot.',
      })
    }
  }

  async function loadSnapshot() {
    try {
      const selectedPath = await openDialog({
        title: 'Load comparison data',
        multiple: false,
        directory: false,
        filters: [
          {
            name: 'JSON',
            extensions: ['json'],
          },
        ],
      })

      if (!selectedPath || Array.isArray(selectedPath)) {
        return
      }

      const contents = await readTextFile(selectedPath)
      const snapshot = normalizeSnapshot(JSON.parse(contents) as unknown)

      if (!snapshot) {
        throw new Error('Selected file is not a valid loan comparison snapshot.')
      }

      startTransition(() => {
        setAssumptions(snapshot.assumptions)
        setLenders(snapshot.lenders)
        setExtraPayments(snapshot.extraPayments)
        setInterestRateInput(formatInterestRatesInput(snapshot.interestRates))
      })

      setFileStatus({
        tone: 'success',
        message: `Loaded ${snapshot.lenders.length} lender columns from JSON.`,
      })
    } catch (error) {
      setFileStatus({
        tone: 'error',
        message:
          error instanceof Error ? error.message : 'Unable to load the selected JSON file.',
      })
    }
  }

  const lenderColumns = comparison?.lenders ?? lenders
  const sharedMonthlyCarryingCost =
    assumptions.propertyTaxAnnual / 12 +
    assumptions.homeownersInsuranceAnnual / 12 +
    assumptions.hoaMonthly +
    assumptions.utilitiesMonthly +
    assumptions.otherMonthly

  const totalMonthlyRow = comparison?.rows.find((row) => row.key === 'totalMonthlyHousing')
  const totalInterestRow = comparison?.rows.find((row) => row.key === 'totalInterest')
  const cheapestMonthlyIndex = totalMonthlyRow ? findLowestIndex(totalMonthlyRow.values) : -1
  const cheapestInterestIndex = totalInterestRow ? findLowestIndex(totalInterestRow.values) : -1
  const activeTabMeta = appTabs.find((tab) => tab.id === activeTab) ?? appTabs[0]
  const { actualDownPaymentPercent, targetGapPercent, targetGapAmount } =
    calculateTargetInvestmentGap(assumptions)
  const effectiveInterestRates = sanitizeInterestRates(interestRateInput)
  const rateSensitivity = comparison?.rateSensitivity ?? []
  const minSensitivityRate = rateSensitivity[0]?.annualRate ?? effectiveInterestRates[0] ?? 0
  const maxSensitivityRate =
    rateSensitivity[rateSensitivity.length - 1]?.annualRate ?? effectiveInterestRates.at(-1) ?? 0
  const maxSensitivityInterest = Math.max(
    ...rateSensitivity.map((point) => point.totalInterest),
    1,
  )

  const statusTone = errorMessage ? 'error' : isCalculating || !comparison ? 'pending' : 'ready'
  const statusLabel = errorMessage
    ? 'Rust engine unavailable'
    : isCalculating || !comparison
      ? 'Refreshing comparison'
      : 'Rust engine synced'

  return (
    <div className="page-shell">
      <header className="hero-panel">
        <div className="hero-copy">
          <p className="eyebrow">Tauri 2 and Rust mortgage comparison</p>
          <h1>Compare lender offers against the full cost of owning the home.</h1>
          <p className="lede">
            Adjust the property assumptions, keep lender columns in a dedicated tab, and
            review payoff speed with extra monthly principal in the charts tab.
          </p>

          <div className="hero-actions">
            <button type="button" className="action-button" onClick={() => void saveSnapshot()}>
              Save JSON
            </button>
            <button type="button" className="subtle-button" onClick={() => void loadSnapshot()}>
              Load JSON
            </button>
          </div>

          {fileStatus ? (
            <div className={`inline-banner ${fileStatus.tone}`}>{fileStatus.message}</div>
          ) : null}
        </div>

        <div className="hero-metrics">
          <article className="metric-card accent-card">
            <span className="metric-label">Lowest monthly outlay</span>
            <strong className="metric-value">
              {cheapestMonthlyIndex >= 0 && totalMonthlyRow
                ? formatValue(totalMonthlyRow.values[cheapestMonthlyIndex], 'currency')
                : 'Calculating...'}
            </strong>
            <span className="metric-copy">
              {cheapestMonthlyIndex >= 0
                ? lenderColumns[cheapestMonthlyIndex].name
                : 'Waiting on lender results'}
            </span>
          </article>

          <article className="metric-card">
            <span className="metric-label">Shared carrying costs</span>
            <strong className="metric-value">
              {formatValue(sharedMonthlyCarryingCost, 'currency')}
            </strong>
            <span className="metric-copy">Taxes, insurance, HOA, utilities, and other</span>
          </article>

          <article className="metric-card">
            <span className="metric-label">Lowest lifetime interest</span>
            <strong className="metric-value">
              {cheapestInterestIndex >= 0 && totalInterestRow
                ? formatValue(totalInterestRow.values[cheapestInterestIndex], 'currency')
                : 'Calculating...'}
            </strong>
            <span className="metric-copy">
              {cheapestInterestIndex >= 0
                ? lenderColumns[cheapestInterestIndex].name
                : 'Waiting on amortization summary'}
            </span>
          </article>
        </div>
      </header>

      <section className="panel tab-shell">
        <div className="tab-strip" role="tablist" aria-label="Calculator sections">
          {appTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`tab-button ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <strong>{tab.label}</strong>
              <span>{tab.copy}</span>
            </button>
          ))}
        </div>

        <div className="tab-overview">
          <div>
            <p className="eyebrow">Current workspace</p>
            <h2>{activeTabMeta.label}</h2>
            <p className="panel-copy">{activeTabMeta.copy}</p>
          </div>
          <div className={`status-chip ${statusTone}`} aria-live="polite">
            {statusLabel}
          </div>
        </div>
      </section>

      {errorMessage ? (
        <div className="error-banner">
          {errorMessage}. Open the desktop app with <code>npm run tauri dev</code> to use the
          Rust calculation engine.
        </div>
      ) : null}

      {activeTab === 'assumptions' ? (
        <section className="panel">
          <div className="section-heading">
            <div>
              <h2>Property assumptions</h2>
              <p className="panel-copy">
                These inputs stay shared so each lender column only reflects rate and fee
                differences.
              </p>
            </div>
          </div>

          <div className="form-grid">
            {scenarioFields.map((field) => (
              <label className="field" key={field.key}>
                <span>{field.label}</span>
                <input
                  type="number"
                  min={field.min}
                  step={field.step}
                  value={assumptions[field.key]}
                  onChange={(event) => updateAssumption(field.key, event.target.value)}
                />
              </label>
            ))}
          </div>

          <div className="assumption-note">
            <strong>Stock comparison assumption</strong>
            <span>
              This view assumes a fixed 20.00% down-payment goal. If you put
              {` ${formatValue(actualDownPaymentPercent, 'percentage')} `}
              down, the remaining
              {` ${formatValue(targetGapPercent, 'percentage')} `}
              ({formatValue(targetGapAmount, 'currency')}) is treated as investable upfront cash.
            </span>
          </div>
        </section>
      ) : null}

      {activeTab === 'lenders' ? (
        <section className="panel">
          <div className="section-heading section-heading-inline">
            <div>
              <h2>Lender columns</h2>
              <p className="panel-copy">
                Edit lender names, rates, and upfront fees. Each lender becomes a dedicated
                comparison column.
              </p>
            </div>

            <button type="button" className="action-button" onClick={addLender}>
              Add lender
            </button>
          </div>

          <div className="lender-grid">
            {lenders.map((lender, index) => (
              <article className="lender-card" key={lender.id}>
                <div className="lender-card-header">
                  <div>
                    <span className="kicker">Column {index + 1}</span>
                    <h3>{lender.name || `Lender ${index + 1}`}</h3>
                  </div>

                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => removeLender(lender.id)}
                    disabled={lenders.length === 1}
                  >
                    Remove
                  </button>
                </div>

                <div className="lender-fields">
                  <label className="field">
                    <span>Lender name</span>
                    <input
                      type="text"
                      value={lender.name}
                      onChange={(event) => updateLender(lender.id, 'name', event.target.value)}
                    />
                  </label>

                  <label className="field">
                    <span>Interest rate (%)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={lender.annualRate}
                      onChange={(event) =>
                        updateLender(lender.id, 'annualRate', event.target.value)
                      }
                    />
                  </label>

                  <label className="field">
                    <span>Estimated lender fees</span>
                    <input
                      type="number"
                      min="0"
                      step="50"
                      value={lender.estimatedFees}
                      onChange={(event) =>
                        updateLender(lender.id, 'estimatedFees', event.target.value)
                      }
                    />
                  </label>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {activeTab === 'comparison' ? (
        <section className="panel comparison-panel">
          <div className="section-heading">
            <div>
              <h2>Comparison table</h2>
              <p className="panel-copy">
                Shared property costs repeat in every lender column so total monthly cost stays
                directly comparable.
              </p>
            </div>
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  {lenderColumns.map((lender) => (
                    <th scope="col" key={lender.id}>
                      <div className="column-heading">
                        <strong>{lender.name}</strong>
                        <span>{formatValue(lender.annualRate, 'percentage')}</span>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {comparison ? (
                  comparison.rows.map((row, index) => (
                    <Fragment key={row.key}>
                      {index === 0 || comparison.rows[index - 1].section !== row.section ? (
                        <tr className="section-row">
                          <th colSpan={comparison.lenders.length + 1}>{row.section}</th>
                        </tr>
                      ) : null}

                      <tr>
                        <th scope="row">{row.label}</th>
                        {row.values.map((value, valueIndex) => (
                          <td key={`${row.key}-${comparison.lenders[valueIndex].id}`}>
                            {formatValue(value, row.format)}
                          </td>
                        ))}
                      </tr>
                    </Fragment>
                  ))
                ) : (
                  <tr>
                    <td className="placeholder-row" colSpan={lenderColumns.length + 1}>
                      Calculating lender comparison...
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {activeTab === 'charts' ? (
        <section className="panel comparison-panel">
          <div className="section-heading">
            <div>
              <h2>Payoff charts</h2>
              <p className="panel-copy">
                Each card charts payoff progress for the scheduled payment and your custom
                extra monthly principal scenarios. PMI is included in the lender results, and the
                stock panel shows what those same cash flows could earn at an assumed 8% return.
              </p>
            </div>

            <div className="chart-toolbar">
              <div className="mode-toggle" role="tablist" aria-label="Chart mode">
                {chartModeOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="tab"
                    aria-selected={chartMode === option.id}
                    className={`mode-button ${chartMode === option.id ? 'active' : ''}`}
                    onClick={() => setChartMode(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="scenario-editor">
            <div>
              <span className="kicker">Extra payment scenarios</span>
              <p className="panel-copy">
                The scheduled payment is always included. Add or edit the extra principal amounts
                to redraw every lender chart.
              </p>
            </div>

            <div className="extra-payment-list">
              {extraPayments.map((payment, index) => (
                <article className="extra-payment-card" key={`extra-payment-${index}`}>
                  <label className="field">
                    <span>Extra payment {index + 1}</span>
                    <input
                      type="number"
                      min="0"
                      step="25"
                      value={payment}
                      onChange={(event) => updateExtraPayment(index, event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => removeExtraPayment(index)}
                  >
                    Remove
                  </button>
                </article>
              ))}

              <button
                type="button"
                className="action-button add-scenario-button"
                onClick={addExtraPayment}
              >
                Add scenario
              </button>
            </div>
          </div>

          {comparison ? (
            <div className="chart-grid">
              {comparison.charts.map((chart) => {
                const baseline = chart.scenarios[0]
                const maxMonth = Math.max(...chart.scenarios.map((scenario) => scenario.monthsToPayoff))
                const maxValue = Math.max(
                  ...chart.scenarios.flatMap((scenario) =>
                    scenario.points.map((point) => getChartValue(point, chartMode)),
                  ),
                  1,
                )
                const maxStockValue = Math.max(
                  ...chart.stockScenarios.flatMap((scenario) =>
                    scenario.points.map((point) => point.balance),
                  ),
                  1,
                )
                const hoveredMonth =
                  chartHover?.lenderId === chart.lenderId ? chartHover.month : null
                const hoveredX =
                  hoveredMonth === null ? null : createChartX(hoveredMonth, maxMonth)
                const hoveredValues =
                  hoveredMonth === null
                    ? []
                    : chart.scenarios.map((scenario) => ({
                        scenario,
                        point: findPointForMonth(scenario.points, hoveredMonth),
                      }))

                return (
                  <article className="chart-card" key={chart.lenderId}>
                    <div className="chart-header">
                      <div>
                        <span className="kicker">{formatValue(chart.annualRate, 'percentage')}</span>
                        <h3>{chart.lenderName}</h3>
                      </div>
                      <div className="chart-meta">
                        <span>Investable upfront cash</span>
                        <strong>{formatValue(chart.upfrontStockInvestment, 'currency')}</strong>
                        <span>
                          20.00% goal vs {formatValue(actualDownPaymentPercent, 'percentage')} actual
                        </span>
                        <span>Base P+I</span>
                        <strong>{formatValue(chart.monthlyPrincipalInterest, 'currency')}</strong>
                      </div>
                    </div>

                    <div className="scenario-grid">
                      {chart.scenarios.map((scenario, index) => {
                        const interestSaved = baseline.totalInterest - scenario.totalInterest
                        const stockScenario = chart.stockScenarios[index]

                        return (
                          <article
                            className="scenario-chip"
                            key={`${chart.lenderId}-${scenario.extraMonthlyPayment}`}
                          >
                            <div className="scenario-chip-title">
                              <span
                                className="swatch"
                                style={{ backgroundColor: chartColors[index % chartColors.length] }}
                              ></span>
                              <strong>{formatExtraPayment(scenario.extraMonthlyPayment)}</strong>
                            </div>
                            <span>Closes in {formatDuration(scenario.monthsToPayoff)}</span>
                            <span>
                              {scenario.extraMonthlyPayment === 0
                                ? 'Reference schedule'
                                : `${formatValue(interestSaved, 'currency')} less interest`}
                            </span>
                            <span>Stock value {formatValue(stockScenario.finalBalance, 'currency')}</span>
                            <span>Stock earnings {formatValue(stockScenario.earnings, 'currency')}</span>
                          </article>
                        )
                      })}
                    </div>

                    <div className="chart-stack">
                      <section className="chart-section">
                        <div className="chart-section-header">
                          <div>
                            <span className="kicker">Mortgage payoff</span>
                            <h4>{getChartMetricLabel(chartMode)}</h4>
                          </div>
                        </div>

                        <div className="chart-shell">
                          {hoveredMonth !== null ? (
                            <div className="chart-tooltip">
                              <strong>
                                Month {hoveredMonth} · {formatDuration(hoveredMonth)}
                              </strong>
                              <span>{getChartMetricLabel(chartMode)}</span>
                              {hoveredValues.map(({ scenario, point }, index) => (
                                <div
                                  className="chart-tooltip-row"
                                  key={`${chart.lenderId}-${scenario.extraMonthlyPayment}-tooltip`}
                                >
                                  <span className="scenario-chip-title">
                                    <span
                                      className="swatch"
                                      style={{ backgroundColor: chartColors[index % chartColors.length] }}
                                    ></span>
                                    {formatExtraPayment(scenario.extraMonthlyPayment)}
                                  </span>
                                  <strong>
                                    {describeHoveredValue(
                                      chartMode,
                                      point,
                                      hoveredMonth,
                                      scenario.monthsToPayoff,
                                    )}
                                  </strong>
                                </div>
                              ))}
                            </div>
                          ) : null}

                          <svg
                            viewBox={`0 0 ${chartView.width} ${chartView.height}`}
                            aria-label={`${chart.lenderName} payoff chart`}
                            onMouseMove={(event) =>
                              handleChartMouseMove(event, chart.lenderId, maxMonth)
                            }
                            onMouseLeave={() =>
                              setChartHover((current) =>
                                current?.lenderId === chart.lenderId ? null : current,
                              )
                            }
                          >
                            {[0.25, 0.5, 0.75].map((stop) => {
                              const y =
                                chartView.paddingY +
                                (1 - stop) * (chartView.height - chartView.paddingY * 2)

                              return (
                                <line
                                  key={`${chart.lenderId}-${stop}`}
                                  x1={chartView.paddingX}
                                  y1={y}
                                  x2={chartView.width - chartView.paddingX}
                                  y2={y}
                                  className="chart-grid-line"
                                />
                              )
                            })}

                            {chart.scenarios.map((scenario, index) => (
                              <Fragment key={`${chart.lenderId}-path-${scenario.extraMonthlyPayment}`}>
                                <path
                                  d={createChartPath(scenario.points, maxMonth, maxValue, chartMode)}
                                  fill="none"
                                  stroke={chartColors[index % chartColors.length]}
                                  strokeWidth="3"
                                  strokeLinecap="round"
                                />
                                {hoveredMonth !== null ? (
                                  <circle
                                    cx={createChartX(hoveredMonth, maxMonth)}
                                    cy={createChartY(
                                      getChartValue(
                                        findPointForMonth(scenario.points, hoveredMonth),
                                        chartMode,
                                      ),
                                      maxValue,
                                    )}
                                    r="5"
                                    className="chart-point-marker"
                                    fill={chartColors[index % chartColors.length]}
                                  />
                                ) : null}
                              </Fragment>
                            ))}

                            {hoveredX !== null ? (
                              <line
                                x1={hoveredX}
                                y1={chartView.paddingY}
                                x2={hoveredX}
                                y2={chartView.height - chartView.paddingY}
                                className="chart-guide-line"
                              />
                            ) : null}

                            <line
                              x1={chartView.paddingX}
                              y1={chartView.height - chartView.paddingY}
                              x2={chartView.width - chartView.paddingX}
                              y2={chartView.height - chartView.paddingY}
                              className="chart-axis-line"
                            />
                            <text
                              x={chartView.paddingX}
                              y={chartView.height - 8}
                              className="chart-axis-label"
                            >
                              0
                            </text>
                            <text
                              x={chartView.width / 2}
                              y={chartView.height - 8}
                              textAnchor="middle"
                              className="chart-axis-label"
                            >
                              {formatDuration(Math.round(maxMonth / 2))}
                            </text>
                            <text
                              x={chartView.width - chartView.paddingX}
                              y={chartView.height - 8}
                              textAnchor="end"
                              className="chart-axis-label"
                            >
                              {formatDuration(maxMonth)}
                            </text>
                          </svg>
                        </div>
                      </section>

                      <section className="chart-section">
                        <div className="chart-section-header">
                          <div>
                            <span className="kicker">Stock market alternative</span>
                            <h4>Ending balance at 8% annual return</h4>
                          </div>
                        </div>

                        <div className="chart-shell">
                          {hoveredMonth !== null ? (
                            <div className="chart-tooltip stock-tooltip">
                              <strong>
                                Month {hoveredMonth} · {formatDuration(hoveredMonth)}
                              </strong>
                              <span>Projected stock value</span>
                              {chart.stockScenarios.map((scenario, index) => {
                                const point = findInvestmentPointForMonth(
                                  scenario.points,
                                  hoveredMonth,
                                )

                                return (
                                  <div
                                    className="chart-tooltip-row"
                                    key={`${chart.lenderId}-${scenario.monthlyContribution}-stock-tooltip`}
                                  >
                                    <span className="scenario-chip-title">
                                      <span
                                        className="swatch"
                                        style={{ backgroundColor: chartColors[index % chartColors.length] }}
                                      ></span>
                                      {formatExtraPayment(scenario.monthlyContribution)}
                                    </span>
                                    <div className="tooltip-value-stack">
                                      <strong>{formatValue(point.balance, 'currency')}</strong>
                                      <span>Earned {formatValue(point.earnings, 'currency')}</span>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          ) : null}

                          <svg
                            viewBox={`0 0 ${chartView.width} ${chartView.height}`}
                            aria-label={`${chart.lenderName} stock growth chart`}
                            onMouseMove={(event) =>
                              handleChartMouseMove(event, chart.lenderId, maxMonth)
                            }
                            onMouseLeave={() =>
                              setChartHover((current) =>
                                current?.lenderId === chart.lenderId ? null : current,
                              )
                            }
                          >
                            {[0.25, 0.5, 0.75].map((stop) => {
                              const y =
                                chartView.paddingY +
                                (1 - stop) * (chartView.height - chartView.paddingY * 2)

                              return (
                                <line
                                  key={`${chart.lenderId}-stock-${stop}`}
                                  x1={chartView.paddingX}
                                  y1={y}
                                  x2={chartView.width - chartView.paddingX}
                                  y2={y}
                                  className="chart-grid-line"
                                />
                              )
                            })}

                            {chart.stockScenarios.map((scenario, index) => (
                              <Fragment
                                key={`${chart.lenderId}-stock-path-${scenario.monthlyContribution}`}
                              >
                                <path
                                  d={createInvestmentChartPath(scenario.points, maxMonth, maxStockValue)}
                                  fill="none"
                                  stroke={chartColors[index % chartColors.length]}
                                  strokeWidth="3"
                                  strokeLinecap="round"
                                />
                                {hoveredMonth !== null ? (
                                  <circle
                                    cx={createChartX(hoveredMonth, maxMonth)}
                                    cy={createChartY(
                                      findInvestmentPointForMonth(scenario.points, hoveredMonth)
                                        .balance,
                                      maxStockValue,
                                    )}
                                    r="5"
                                    className="chart-point-marker"
                                    fill={chartColors[index % chartColors.length]}
                                  />
                                ) : null}
                              </Fragment>
                            ))}

                            {hoveredX !== null ? (
                              <line
                                x1={hoveredX}
                                y1={chartView.paddingY}
                                x2={hoveredX}
                                y2={chartView.height - chartView.paddingY}
                                className="chart-guide-line"
                              />
                            ) : null}

                            <line
                              x1={chartView.paddingX}
                              y1={chartView.height - chartView.paddingY}
                              x2={chartView.width - chartView.paddingX}
                              y2={chartView.height - chartView.paddingY}
                              className="chart-axis-line"
                            />
                            <text
                              x={chartView.paddingX}
                              y={chartView.height - 8}
                              className="chart-axis-label"
                            >
                              0
                            </text>
                            <text
                              x={chartView.width / 2}
                              y={chartView.height - 8}
                              textAnchor="middle"
                              className="chart-axis-label"
                            >
                              {formatDuration(Math.round(maxMonth / 2))}
                            </text>
                            <text
                              x={chartView.width - chartView.paddingX}
                              y={chartView.height - 8}
                              textAnchor="end"
                              className="chart-axis-label"
                            >
                              {formatDuration(maxMonth)}
                            </text>
                          </svg>
                        </div>
                      </section>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="empty-state">Calculating payoff chart scenarios...</div>
          )}
        </section>
      ) : null}

      {activeTab === 'rateSensitivity' ? (
        <section className="panel comparison-panel">
          <div className="section-heading">
            <div>
              <h2>Interest rate sensitivity</h2>
              <p className="panel-copy">
                Provide a list of interest rates and compare how much total lifetime interest the
                same loan would generate with your current down payment.
              </p>
            </div>
          </div>

          <div className="scenario-editor rate-editor">
            <label className="field rate-list-field">
              <span>Interest rates (%)</span>
              <input
                type="text"
                value={interestRateInput}
                onChange={(event) => setInterestRateInput(event.target.value)}
                placeholder="4.5, 5, 5.5, 6"
              />
            </label>

            <div className="assumption-note rate-assumption-note">
              <strong>Current loan basis</strong>
              <span>
                Purchase price {formatValue(assumptions.purchasePrice, 'currency')} with down
                payment {formatValue(assumptions.downPayment, 'currency')} over
                {` ${assumptions.loanTermYears} years`}.
              </span>
            </div>
          </div>

          {comparison ? (
            <div className="rate-sensitivity-layout">
              <div className="chart-shell rate-chart-shell">
                <svg
                  viewBox={`0 0 ${chartView.width} ${chartView.height}`}
                  aria-label="Interest rate sensitivity chart"
                >
                  {[0.25, 0.5, 0.75].map((stop) => {
                    const y =
                      chartView.paddingY +
                      (1 - stop) * (chartView.height - chartView.paddingY * 2)

                    return (
                      <line
                        key={`rate-grid-${stop}`}
                        x1={chartView.paddingX}
                        y1={y}
                        x2={chartView.width - chartView.paddingX}
                        y2={y}
                        className="chart-grid-line"
                      />
                    )
                  })}

                  <path
                    d={createRateChartPath(
                      rateSensitivity,
                      minSensitivityRate,
                      maxSensitivityRate,
                      maxSensitivityInterest,
                    )}
                    fill="none"
                    stroke={chartColors[0]}
                    strokeWidth="4"
                    strokeLinecap="round"
                  />

                  {rateSensitivity.map((point, index) => {
                    const x = createRateChartX(
                      point.annualRate,
                      minSensitivityRate,
                      maxSensitivityRate,
                    )
                    const y = createChartY(point.totalInterest, maxSensitivityInterest)

                    return (
                      <Fragment key={`rate-point-${point.annualRate}`}>
                        <circle
                          cx={x}
                          cy={y}
                          r="6"
                          className="chart-point-marker"
                          fill={chartColors[index % chartColors.length]}
                        />
                        <text x={x} y={y - 12} textAnchor="middle" className="chart-axis-label">
                          {formatValue(point.annualRate, 'percentage')}
                        </text>
                      </Fragment>
                    )
                  })}

                  <line
                    x1={chartView.paddingX}
                    y1={chartView.height - chartView.paddingY}
                    x2={chartView.width - chartView.paddingX}
                    y2={chartView.height - chartView.paddingY}
                    className="chart-axis-line"
                  />
                  <text x={chartView.paddingX} y={chartView.height - 8} className="chart-axis-label">
                    {formatValue(minSensitivityRate, 'percentage')}
                  </text>
                  <text
                    x={chartView.width / 2}
                    y={chartView.height - 8}
                    textAnchor="middle"
                    className="chart-axis-label"
                  >
                    Interest rate
                  </text>
                  <text
                    x={chartView.width - chartView.paddingX}
                    y={chartView.height - 8}
                    textAnchor="end"
                    className="chart-axis-label"
                  >
                    {formatValue(maxSensitivityRate, 'percentage')}
                  </text>
                </svg>
              </div>

              <div className="rate-sensitivity-grid">
                {rateSensitivity.map((point) => (
                  <article className="scenario-chip rate-sensitivity-card" key={point.annualRate}>
                    <strong>{formatValue(point.annualRate, 'percentage')}</strong>
                    <span>Total interest {formatValue(point.totalInterest, 'currency')}</span>
                    <span>
                      Monthly P+I {formatValue(point.monthlyPrincipalInterest, 'currency')}
                    </span>
                  </article>
                ))}
              </div>
            </div>
          ) : (
            <div className="empty-state">Calculating interest-rate sensitivity...</div>
          )}
        </section>
      ) : null}
    </div>
  )
}

export default App
