'use client'

export const dynamic = 'force-dynamic'

import React, { useEffect, useState, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/providers/auth-provider'
import { createClient } from '@/lib/supabase/client'
import {
  TrendingUp,
  TrendingDown,
  DollarSign,
  RefreshCw,
  Loader2,
  Calendar,
  Receipt,
  Download,
  BarChart3,
  Award,
  Search,
  ChevronDown,
  ChevronRight
} from 'lucide-react'
import { getBusinessShiftRange, formatBusinessDate } from '@/lib/date-utils'
import { getTableDisplayName } from '@/lib/table-utils'
import { BillReceiptModal } from '@/components/bill-receipt-modal'

type TimePeriod = 'today' | 'yesterday' | 'this_week' | 'this_month' | 'last_month' | 'custom'
type AnalyticsTab = 'overview' | 'menu_staff' | 'ledger'
type LedgerGroupBy = 'day' | 'table' | 'payment'

interface LedgerEntry {
  id: string
  orderNumber: number | string
  tableLabel: string
  dateTime: string
  dateStr: string
  amount: number
  subtotal: number
  taxAmount: number
  paymentMethod: string
  status: string
  itemCount: number
}

interface AnalyticsSummary {
  current: {
    gross_sales: number
    net_sales: number
    tax_collected: number
    discounts: number
    service_charges: number
    total_bills: number
    settled_bills: number
    open_bills: number
    cancelled_count: number
    cancelled_amount: number
    avg_ticket: number
    avg_turn_minutes: number
    cash_total: number
    upi_total: number
    card_total: number
  }
  previous: {
    gross_sales: number
    net_sales: number
    total_bills: number
    avg_ticket: number
  }
  split: {
    food_sales: number
    bar_sales: number
    other_sales: number
    food_qty: number
    bar_qty: number
  }
  hourly: Array<{ hour: number; orders: number; sales: number }>
  top_items: Array<{ name: string; printer_type: string; qty: number; revenue: number }>
  categories: Array<{ name: string; printer_type: string; qty: number; revenue: number }>
  staff: Array<{ name: string; role: string; orders: number; sales: number; avg_ticket: number }>
  tables: Array<{ table_id: string; table_label: string; orders: number; sales: number; avg_ticket: number }>
}

const LEDGER_PAGE_SIZE = 50
const DEFAULT_SHIFT_HOURS = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2]

function formatHourLabel(hour24: number): string {
  if (hour24 === 0) return '12a'
  if (hour24 === 12) return '12p'
  return hour24 > 12 ? `${hour24 - 12}p` : `${hour24}a`
}

function formatINR(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`
}

function getDeltaPct(curr: number, prev: number): number | null {
  if (!prev || prev <= 0) return null
  return ((curr - prev) / prev) * 100
}

function DeltaBadge({ curr, prev, comparisonLabel }: { curr: number; prev: number; comparisonLabel: string }) {
  const pct = getDeltaPct(curr, prev)
  if (pct === null) {
    return <span className="text-xs text-zinc-400">No data for {comparisonLabel}</span>
  }
  const isUp = pct >= 0
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium ${
        isUp ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
      }`}
    >
      {isUp ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
      {isUp ? '+' : ''}
      {pct.toFixed(1)}% vs {comparisonLabel}
    </span>
  )
}

function getPreviousRange(startIso: string, endIso: string, period: TimePeriod): { prevStartIso: string; prevEndIso: string; label: string } {
  const s = new Date(startIso)
  const e = new Date(endIso)
  const durationMs = e.getTime() - s.getTime() + 1

  if (period === 'this_month') {
    const prev = getBusinessShiftRange('last_month')
    return { prevStartIso: prev.startIso, prevEndIso: prev.endIso, label: 'last month' }
  }
  if (period === 'last_month') {
    const prevEnd = new Date(s.getTime() - 1)
    const prevStart = new Date(prevEnd.getFullYear(), prevEnd.getMonth(), 1, 5, 0, 0, 0)
    return { prevStartIso: prevStart.toISOString(), prevEndIso: prevEnd.toISOString(), label: 'prior month' }
  }

  const prevEnd = new Date(s.getTime() - 1)
  const prevStart = new Date(s.getTime() - durationMs)
  const label =
    period === 'today' ? 'yesterday' :
    period === 'yesterday' ? 'prior day' :
    period === 'this_week' ? 'last week' : 'prior period'

  return { prevStartIso: prevStart.toISOString(), prevEndIso: prevEnd.toISOString(), label }
}

export default function PracticalAnalyticsLedger() {
  const { profile } = useAuth()
  const router = useRouter()
  const supabase = createClient()

  useEffect(() => {
    if (profile && profile.role !== 'admin') {
      router.replace('/dashboard')
    }
  }, [profile, router])

  const [activeTab, setActiveTab] = useState<AnalyticsTab>('overview')
  const [period, setPeriod] = useState<TimePeriod>('today')
  const [customStartDate, setCustomStartDate] = useState<string>('')
  const [customEndDate, setCustomEndDate] = useState<string>('')

  const [paymentFilter, setPaymentFilter] = useState<'all' | 'cash' | 'upi' | 'card'>('all')
  const [groupBy, setGroupBy] = useState<LedgerGroupBy>('day')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [showCancelled, setShowCancelled] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  const [summary, setSummary] = useState<AnalyticsSummary | null>(null)
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntry[]>([])
  const [ledgerHasMore, setLedgerHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const getDateRange = useCallback(() => {
    return getBusinessShiftRange(period, customStartDate, customEndDate)
  }, [period, customStartDate, customEndDate])

  const comparisonLabel = useMemo(() => {
    const { startIso, endIso } = getDateRange()
    return getPreviousRange(startIso, endIso, period).label
  }, [getDateRange, period])

  const mapOrdersToLedger = (ordersData: any[], paymentMap: Map<string, any>): LedgerEntry[] => {
    return (ordersData || []).map((o: any) => {
      const payment = paymentMap.get(o.id)
      let resolvedMethod = 'cash'
      if (payment?.method) resolvedMethod = String(payment.method).toLowerCase()
      else if (o.payment_method && o.payment_method !== 'pending') resolvedMethod = String(o.payment_method).toLowerCase()

      const amt = Number(o.total_amount) || 0
      const sub = Number(o.subtotal) || amt / 1.05
      const tax = Number(o.tax_amount) || amt - sub
      const eventTime = o.completed_at || o.created_at

      return {
        id: o.id,
        orderNumber: o.order_number || o.id.slice(0, 4),
        tableLabel: o.tables ? getTableDisplayName(o.tables) : 'Takeaway',
        dateTime: eventTime,
        dateStr: formatBusinessDate(eventTime),
        amount: amt,
        subtotal: sub,
        taxAmount: tax,
        paymentMethod: resolvedMethod,
        status: o.status === 'cancelled'
          ? 'cancelled'
          : o.status === 'completed' || o.payment_status === 'paid'
          ? 'settled'
          : 'open',
        itemCount: o.order_items?.length || 0,
      }
    })
  }

  const fetchAnalytics = useCallback(async (isSilent = false) => {
    const restaurantId = profile?.restaurant_id
    if (!restaurantId) return

    if (!isSilent) setSyncing(true)
    const { startIso, endIso } = getDateRange()
    const { prevStartIso, prevEndIso } = getPreviousRange(startIso, endIso, period)

    try {
      const summaryPromise = supabase.rpc('get_analytics_summary', {
        p_restaurant_id: restaurantId,
        p_start: startIso,
        p_end: endIso,
        p_prev_start: prevStartIso,
        p_prev_end: prevEndIso,
        p_tz: 'Asia/Kolkata',
      })

      let ordersQuery = supabase
        .from('orders')
        .select(`
          id,
          order_number,
          total_amount,
          subtotal,
          tax_amount,
          status,
          payment_method,
          payment_status,
          created_at,
          completed_at,
          tables (number, label),
          order_items (id)
        `)
        .eq('restaurant_id', restaurantId)
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: false })
        .range(0, LEDGER_PAGE_SIZE - 1)

      if (!showCancelled) {
        ordersQuery = ordersQuery.neq('status', 'cancelled')
      }

      const paymentsPromise = supabase
        .from('payments')
        .select('order_id, method')
        .eq('restaurant_id', restaurantId)
        .gte('created_at', startIso)
        .lte('created_at', endIso)

      const [{ data: rpcData, error: rpcErr }, { data: ordersData, error: ordersErr }, { data: paymentsData }] =
        await Promise.all([summaryPromise, ordersQuery, paymentsPromise])

      if (rpcErr) throw rpcErr
      if (ordersErr) throw ordersErr

      setSummary(rpcData as AnalyticsSummary)

      const paymentMap = new Map<string, any>()
      paymentsData?.forEach((p: any) => {
        if (p.order_id) paymentMap.set(p.order_id, p)
      })

      const mapped = mapOrdersToLedger(ordersData || [], paymentMap)
      setLedgerEntries(mapped)
      setLedgerHasMore((ordersData || []).length === LEDGER_PAGE_SIZE)
      setError(null)
    } catch (err: any) {
      console.error('Error fetching analytics:', err)
      setError(err.message || 'Failed to sync analytics.')
    } finally {
      setLoading(false)
      setSyncing(false)
    }
  }, [profile?.restaurant_id, getDateRange, period, showCancelled, supabase])

  const loadMoreLedger = async () => {
    const restaurantId = profile?.restaurant_id
    if (!restaurantId || loadingMore || !ledgerHasMore) return

    setLoadingMore(true)
    const { startIso, endIso } = getDateRange()
    const from = ledgerEntries.length
    const to = from + LEDGER_PAGE_SIZE - 1

    try {
      let query = supabase
        .from('orders')
        .select(`
          id,
          order_number,
          total_amount,
          subtotal,
          tax_amount,
          status,
          payment_method,
          payment_status,
          created_at,
          completed_at,
          tables (number, label),
          order_items (id)
        `)
        .eq('restaurant_id', restaurantId)
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: false })
        .range(from, to)

      if (!showCancelled) {
        query = query.neq('status', 'cancelled')
      }

      const { data: moreOrders, error: moreErr } = await query
      if (moreErr) throw moreErr

      const mapped = mapOrdersToLedger(moreOrders || [], new Map())
      setLedgerEntries(prev => [...prev, ...mapped])
      setLedgerHasMore((moreOrders || []).length === LEDGER_PAGE_SIZE)
    } catch (err: any) {
      console.error('Error loading more bills:', err)
    } finally {
      setLoadingMore(false)
    }
  }

  useEffect(() => {
    fetchAnalytics()
  }, [fetchAnalytics])

  const filteredEntries = useMemo(() => {
    return ledgerEntries.filter(entry => {
      if (paymentFilter !== 'all' && entry.paymentMethod !== paymentFilter) return false
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        const matchesBill = String(entry.orderNumber).toLowerCase().includes(q)
        const matchesTable = entry.tableLabel.toLowerCase().includes(q)
        if (!matchesBill && !matchesTable) return false
      }
      return true
    })
  }, [ledgerEntries, paymentFilter, searchQuery])

  const ledgerGroups = useMemo(() => {
    const map = new Map<string, { key: string; title: string; total: number; cash: number; upi: number; card: number; count: number; entries: LedgerEntry[] }>()
    filteredEntries.forEach(entry => {
      const key =
        groupBy === 'table'
          ? entry.tableLabel
          : groupBy === 'payment'
          ? (entry.status === 'cancelled' ? 'VOID' : entry.paymentMethod.toUpperCase())
          : entry.dateStr

      if (!map.has(key)) {
        map.set(key, { key, title: key, total: 0, cash: 0, upi: 0, card: 0, count: 0, entries: [] })
      }
      const group = map.get(key)!
      if (entry.status !== 'cancelled') {
        group.total += entry.amount
        if (entry.paymentMethod === 'cash') group.cash += entry.amount
        else if (entry.paymentMethod === 'card') group.card += entry.amount
        else group.upi += entry.amount
      }
      group.count += 1
      group.entries.push(entry)
    })

    const groups = Array.from(map.values())
    if (groupBy === 'table' || groupBy === 'payment') {
      groups.sort((a, b) => b.total - a.total)
    }
    return groups
  }, [filteredEntries, groupBy])

  const toggleGroup = (key: string) => {
    setExpandedGroups(prev => ({ ...prev, [key]: !prev[key] }))
  }

  // Continuous hourly series along the 5 AM service day
  const continuousHourly = useMemo(() => {
    const raw = summary?.hourly || []
    const byHour = new Map<number, { hour: number; orders: number; sales: number }>()
    raw.forEach(h => byHour.set(h.hour, h))

    const allHours = [...DEFAULT_SHIFT_HOURS]
    raw.forEach(h => {
      if (!allHours.includes(h.hour)) allHours.push(h.hour)
    })
    allHours.sort((a, b) => {
      const normA = a >= 5 ? a - 5 : a + 19
      const normB = b >= 5 ? b - 5 : b + 19
      return normA - normB
    })

    return allHours.map(hr => byHour.get(hr) || { hour: hr, orders: 0, sales: 0 })
  }, [summary?.hourly])

  const exportToCSV = () => {
    if (filteredEntries.length === 0) return
    const headers = ['Bill Number,Date,Time,Table,Items,Subtotal,Tax,Total Amount,Payment Mode,Status\n']
    const rows = filteredEntries.map(e => {
      const dt = new Date(e.dateTime)
      const date = dt.toLocaleDateString()
      const time = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      return `"${e.orderNumber}","${date}","${time}","${e.tableLabel}","${e.itemCount}","${e.subtotal.toFixed(2)}","${e.taxAmount.toFixed(2)}","${e.amount.toFixed(2)}","${e.paymentMethod.toUpperCase()}","${e.status}"`
    })

    const blob = new Blob([...headers, rows.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `tipsy_sales_ledger_${period}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  if (profile && profile.role !== 'admin') {
    return (
      <div className="flex h-[calc(100vh-4rem)] w-full items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="text-center space-y-2">
          <div className="w-10 h-10 rounded-2xl bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 flex items-center justify-center mx-auto">
            <DollarSign className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">Admin access only</h3>
          <p className="text-xs text-zinc-500">Financial analytics are restricted to restaurant administrators.</p>
        </div>
      </div>
    )
  }

  const curr = summary?.current
  const prev = summary?.previous
  const split = summary?.split
  const totalSplitSales = (split?.food_sales || 0) + (split?.bar_sales || 0) + (split?.other_sales || 0)
  const foodPct = totalSplitSales > 0 ? ((split?.food_sales || 0) / totalSplitSales) * 100 : 0
  const barPct = totalSplitSales > 0 ? ((split?.bar_sales || 0) / totalSplitSales) * 100 : 0

  const totalPayments = (curr?.upi_total || 0) + (curr?.cash_total || 0) + (curr?.card_total || 0)
  const upiPct = totalPayments > 0 ? ((curr?.upi_total || 0) / totalPayments) * 100 : 0
  const cashPct = totalPayments > 0 ? ((curr?.cash_total || 0) / totalPayments) * 100 : 0
  const cardPct = totalPayments > 0 ? ((curr?.card_total || 0) / totalPayments) * 100 : 0

  const hasHourlySales = continuousHourly.some(h => h.sales > 0)
  const maxHourlySales = Math.max(...continuousHourly.map(h => h.sales), 1)
  const peakHour = continuousHourly.reduce<{ hour: number; sales: number; orders: number } | null>(
    (best, h) => (h.sales > 0 && (!best || h.sales > best.sales) ? h : best),
    null
  )

  return (
    <div className="flex flex-col min-h-[calc(100vh-4rem)] lg:h-[calc(100vh-4rem)] lg:overflow-hidden bg-zinc-50/70 dark:bg-zinc-950 font-sans text-foreground antialiased">
      {/* Compact Single-Bar Header (Maximizes vertical space for data) */}
      <header className="border-b border-zinc-200/70 dark:border-zinc-800/80 bg-white dark:bg-zinc-950 px-4 sm:px-6 py-2.5 select-none">
        <div className="max-w-7xl w-full mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Left: Title + Period Selector */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 pr-2 border-r border-zinc-200/80 dark:border-zinc-800">
              <h1 className="text-base font-semibold tracking-tight text-zinc-950 dark:text-white flex items-center gap-1.5">
                Analytics
                {syncing && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-400" />}
              </h1>
              <span
                className="text-[11px] text-zinc-400 hidden xl:inline"
                title="Business day runs from 5:00 AM to 4:59 AM"
              >
                · 5 AM shift
              </span>
            </div>

            <div className="flex items-center gap-1 overflow-x-auto scrollbar-none">
              {[
                { id: 'today', label: 'Today' },
                { id: 'yesterday', label: 'Yesterday' },
                { id: 'this_week', label: 'This week' },
                { id: 'this_month', label: 'This month' },
                { id: 'last_month', label: 'Last month' },
                { id: 'custom', label: 'Custom' },
              ].map(p => (
                <button
                  key={p.id}
                  onClick={() => setPeriod(p.id as TimePeriod)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer shrink-0 ${
                    period === p.id
                      ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Right: View Tabs + Actions */}
          <div className="flex items-center justify-between lg:justify-end gap-2">
            <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-zinc-900 rounded-lg">
              {[
                { id: 'overview', label: 'Overview', icon: BarChart3 },
                { id: 'menu_staff', label: 'Menu & staff', icon: Award },
                { id: 'ledger', label: 'Bills ledger', icon: Receipt },
              ].map(tab => {
                const Icon = tab.icon
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id as AnalyticsTab)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      activeTab === tab.id
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                        : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                onClick={exportToCSV}
                disabled={filteredEntries.length === 0}
                className="h-8 px-2.5 border border-zinc-200 dark:border-zinc-800 rounded-lg bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
                title="Export CSV"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">CSV</span>
              </button>

              <button
                onClick={() => fetchAnalytics()}
                disabled={syncing}
                aria-label="Refresh analytics"
                className="h-8 w-8 border border-zinc-200 dark:border-zinc-800 rounded-lg bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer flex items-center justify-center"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Custom Date Range Picker */}
      {period === 'custom' && (
        <div className="border-b border-zinc-200/70 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 px-4 sm:px-6 py-2.5 text-xs select-none">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center gap-3">
            <Calendar className="w-4 h-4 text-zinc-400 shrink-0" />
            <div className="flex items-center gap-2">
              <span className="text-zinc-500 font-medium">From</span>
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="px-2.5 py-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-zinc-500 font-medium">To</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="px-2.5 py-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-4">
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs font-medium text-rose-600 dark:text-rose-400">
            {error}
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex-1 flex items-center justify-center py-24">
          <Loader2 className="w-6 h-6 animate-spin text-zinc-400" />
        </div>
      ) : (
        <main className={`flex-1 p-4 sm:p-5 lg:p-4 max-w-7xl w-full mx-auto ${
          activeTab === 'overview'
            ? 'flex flex-col gap-3.5 lg:min-h-0 lg:overflow-hidden'
            : 'space-y-4 lg:overflow-y-auto'
        }`}>
          {/* ────────────────────────────────────────────────────────
              TAB 1: OVERVIEW
              ──────────────────────────────────────────────────────── */}
          {activeTab === 'overview' && (
            <>
              {/* 4 KPI Cards — Calm Monochrome Hierarchy */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-1.5">
                  <span className="text-xs font-medium text-zinc-500 block">
                    Total revenue
                  </span>
                  <p className="text-2xl sm:text-[26px] font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white leading-none">
                    {formatINR(curr?.gross_sales || 0)}
                  </p>
                  <div className="pt-0.5 space-y-0.5">
                    <DeltaBadge curr={curr?.gross_sales || 0} prev={prev?.gross_sales || 0} comparisonLabel={comparisonLabel} />
                    <p className="text-xs text-zinc-400 tabular-nums">
                      {curr?.settled_bills || 0} settled · {curr?.open_bills || 0} open
                    </p>
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-1.5">
                  <span className="text-xs font-medium text-zinc-500 block">
                    Net sales
                  </span>
                  <p className="text-2xl sm:text-[26px] font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white leading-none">
                    {formatINR(curr?.net_sales || 0)}
                  </p>
                  <div className="pt-0.5 space-y-0.5">
                    <DeltaBadge curr={curr?.net_sales || 0} prev={prev?.net_sales || 0} comparisonLabel={comparisonLabel} />
                    <p className="text-xs text-zinc-400 tabular-nums">
                      Tax collected: {formatINR(curr?.tax_collected || 0)}
                    </p>
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-1.5">
                  <span className="text-xs font-medium text-zinc-500 block">
                    Average ticket
                  </span>
                  <p className="text-2xl sm:text-[26px] font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white leading-none">
                    {formatINR(curr?.avg_ticket || 0)}
                  </p>
                  <div className="pt-0.5 space-y-0.5">
                    <DeltaBadge curr={curr?.avg_ticket || 0} prev={prev?.avg_ticket || 0} comparisonLabel={comparisonLabel} />
                    <p className="text-xs text-zinc-400 tabular-nums">
                      {curr?.total_bills || 0} total bills
                    </p>
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-1.5">
                  <span className="text-xs font-medium text-zinc-500 block">
                    Voids & discounts
                  </span>
                  <p className={`text-2xl sm:text-[26px] font-semibold tracking-tight tabular-nums leading-none ${
                    (curr?.cancelled_count || 0) > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-zinc-950 dark:text-white'
                  }`}>
                    {curr?.cancelled_count || 0} {(curr?.cancelled_count || 0) === 1 ? 'void' : 'voids'}
                  </p>
                  <div className="pt-0.5 space-y-0.5">
                    <p className="text-xs text-zinc-500 tabular-nums">
                      Voided value: {formatINR(curr?.cancelled_amount || 0)}
                    </p>
                    <p className="text-xs text-zinc-400 tabular-nums">
                      Discounts: {formatINR(curr?.discounts || 0)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Payment Mix + Kitchen vs Bar Split (Clean Unboxed Rows) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 shrink-0">
                {/* Payment Mix */}
                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                      Payment mix
                    </h2>
                    <span className="text-xs font-medium tabular-nums text-zinc-500">
                      {formatINR(totalPayments)}
                    </span>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden flex gap-0.5">
                    {upiPct > 0 && <div style={{ width: `${upiPct}%` }} className="bg-zinc-900 dark:bg-white h-full rounded-full transition-all" />}
                    {cashPct > 0 && <div style={{ width: `${cashPct}%` }} className="bg-emerald-500 h-full rounded-full transition-all" />}
                    {cardPct > 0 && <div style={{ width: `${cardPct}%` }} className="bg-zinc-400 dark:bg-zinc-600 h-full rounded-full transition-all" />}
                  </div>

                  <div className="grid grid-cols-3 gap-4 pt-1">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className="w-2 h-2 rounded-full bg-zinc-900 dark:bg-white" />
                        UPI ({upiPct.toFixed(0)}%)
                      </div>
                      <p className="text-base font-semibold tabular-nums text-zinc-950 dark:text-white mt-1">
                        {formatINR(curr?.upi_total || 0)}
                      </p>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        Cash ({cashPct.toFixed(0)}%)
                      </div>
                      <p className="text-base font-semibold tabular-nums text-zinc-950 dark:text-white mt-1">
                        {formatINR(curr?.cash_total || 0)}
                      </p>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className="w-2 h-2 rounded-full bg-zinc-400 dark:bg-zinc-600" />
                        Card ({cardPct.toFixed(0)}%)
                      </div>
                      <p className="text-base font-semibold tabular-nums text-zinc-950 dark:text-white mt-1">
                        {formatINR(curr?.card_total || 0)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Kitchen vs Bar Split */}
                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                      Kitchen vs. bar split
                    </h2>
                    <span className="text-xs font-medium tabular-nums text-zinc-500">
                      {(split?.food_qty || 0) + (split?.bar_qty || 0)} items
                    </span>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden flex gap-0.5">
                    {foodPct > 0 && <div style={{ width: `${foodPct}%` }} className="bg-amber-500 h-full rounded-full transition-all" />}
                    {barPct > 0 && <div style={{ width: `${barPct}%` }} className="bg-zinc-800 dark:bg-zinc-300 h-full rounded-full transition-all" />}
                  </div>

                  <div className="grid grid-cols-2 gap-6 pt-1">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                        Kitchen food ({foodPct.toFixed(0)}%)
                      </div>
                      <p className="text-base font-semibold tabular-nums text-zinc-950 dark:text-white mt-1">
                        {formatINR(split?.food_sales || 0)}
                      </p>
                      <span className="text-xs text-zinc-400 tabular-nums">{split?.food_qty || 0} items</span>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className="w-2 h-2 rounded-full bg-zinc-800 dark:bg-zinc-300" />
                        Bar & drinks ({barPct.toFixed(0)}%)
                      </div>
                      <p className="text-base font-semibold tabular-nums text-zinc-950 dark:text-white mt-1">
                        {formatINR(split?.bar_sales || 0)}
                      </p>
                      <span className="text-xs text-zinc-400 tabular-nums">{split?.bar_qty || 0} items</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Continuous Hourly Sales Curve (Auto-sizes to remaining vh on desktop) */}
              <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 flex flex-col gap-3 lg:flex-1 lg:min-h-0">
                <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                      Hourly sales
                    </h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Service shift timeline (5:00 AM cutoff)
                    </p>
                  </div>
                  {peakHour && (
                    <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300 tabular-nums">
                      Peak at <span className="font-semibold text-zinc-950 dark:text-white">{formatHourLabel(peakHour.hour)}</span> · {formatINR(peakHour.sales)} ({peakHour.orders} {peakHour.orders === 1 ? 'bill' : 'bills'})
                    </span>
                  )}
                </div>

                {!hasHourlySales ? (
                  <div className="h-44 lg:flex-1 lg:min-h-[140px] flex items-center justify-center text-xs text-zinc-400 border border-dashed border-zinc-200 dark:border-zinc-800 rounded-xl">
                    No hourly sales recorded for this period
                  </div>
                ) : (
                  <div className="relative pt-4 h-48 lg:h-auto lg:flex-1 lg:min-h-[150px] flex flex-col">
                    {/* Subtle Horizontal Gridlines */}
                    <div className="flex flex-col justify-between pointer-events-none absolute inset-x-0 top-4 bottom-6">
                      <div className="border-b border-dashed border-zinc-200/70 dark:border-zinc-800/70 flex justify-end">
                        <span className="text-[10px] text-zinc-400 tabular-nums -mt-4 bg-white dark:bg-zinc-900 pl-1">
                          {formatINR(maxHourlySales)}
                        </span>
                      </div>
                      <div className="border-b border-dashed border-zinc-200/50 dark:border-zinc-800/50 flex justify-end">
                        <span className="text-[10px] text-zinc-400 tabular-nums -mt-4 bg-white dark:bg-zinc-900 pl-1">
                          {formatINR(maxHourlySales / 2)}
                        </span>
                      </div>
                      <div className="border-b border-zinc-200 dark:border-zinc-800" />
                    </div>

                    {/* Continuous Hourly Bars */}
                    <div className="relative flex-1 flex items-end gap-1 sm:gap-2 pr-10">
                      {continuousHourly.map((h, idx) => {
                        const isActive = h.sales > 0
                        const heightPct = isActive ? Math.max(8, Math.round((h.sales / maxHourlySales) * 100)) : 2
                        const isPeak = peakHour && peakHour.hour === h.hour
                        return (
                          <div
                            key={h.hour}
                            className="flex-1 min-w-[16px] flex flex-col items-center justify-end h-full group relative"
                          >
                            {isActive && (
                              <div className="opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none -top-2 absolute bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-[10px] font-medium tabular-nums px-2 py-1 rounded-lg whitespace-nowrap shadow-md z-10">
                                {formatHourLabel(h.hour)} · {formatINR(h.sales)} ({h.orders})
                              </div>
                            )}
                            <div className="w-full flex items-end justify-center flex-1 pb-6">
                              <div
                                style={{ height: `${heightPct}%` }}
                                className={`w-full max-w-[20px] rounded-t-md transition-all ${
                                  !isActive
                                    ? 'bg-zinc-200/80 dark:bg-zinc-800/80'
                                    : isPeak
                                    ? 'bg-amber-500'
                                    : 'bg-zinc-900/80 dark:bg-zinc-200/80 group-hover:bg-amber-500/90'
                                }`}
                              />
                            </div>
                            <span className={`text-[10px] tabular-nums absolute bottom-0 ${
                              isPeak
                                ? 'text-zinc-950 dark:text-white font-semibold'
                                : idx % 2 === 0 || isActive
                                ? 'text-zinc-400'
                                : 'text-transparent sm:text-zinc-300 dark:sm:text-zinc-700'
                            }`}>
                              {formatHourLabel(h.hour)}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ────────────────────────────────────────────────────────
              TAB 2: MENU & STAFF INTELLIGENCE
              ──────────────────────────────────────────────────────── */}
          {activeTab === 'menu_staff' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Top Selling Items */}
              <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-4">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  Top selling items
                </h2>
                {(summary?.top_items || []).length === 0 ? (
                  <p className="text-xs text-zinc-400 py-8 text-center">No item sales in this period.</p>
                ) : (
                  <div className="space-y-3">
                    {(summary?.top_items || []).map((item, idx) => {
                      const maxRev = summary?.top_items?.[0]?.revenue || 1
                      const barWidth = Math.max(4, (item.revenue / maxRev) * 100)
                      return (
                        <div key={`${item.name}-${idx}`} className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-zinc-400 tabular-nums w-4">{idx + 1}.</span>
                              <span className="font-medium text-zinc-900 dark:text-white truncate">{item.name}</span>
                              <span className="text-[10px] font-medium text-zinc-400 shrink-0">
                                {item.printer_type === 'bar' ? 'Bar' : 'Food'}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 shrink-0 tabular-nums">
                              <span className="text-zinc-400">{item.qty}×</span>
                              <span className="font-semibold text-zinc-950 dark:text-white">
                                {formatINR(Number(item.revenue))}
                              </span>
                            </div>
                          </div>
                          <div className="h-1 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                            <div
                              style={{ width: `${barWidth}%` }}
                              className={`h-full rounded-full ${item.printer_type === 'bar' ? 'bg-zinc-800 dark:bg-zinc-300' : 'bg-amber-500'}`}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Category Mix */}
              <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-4">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  Category breakdown
                </h2>
                {(summary?.categories || []).length === 0 ? (
                  <p className="text-xs text-zinc-400 py-8 text-center">No category data in this period.</p>
                ) : (
                  <div className="space-y-3">
                    {(summary?.categories || []).map((cat, idx) => {
                      const maxRev = summary?.categories?.[0]?.revenue || 1
                      const barWidth = Math.max(4, (cat.revenue / maxRev) * 100)
                      return (
                        <div key={`${cat.name}-${idx}`} className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs gap-2">
                            <span className="font-medium text-zinc-900 dark:text-white truncate">{cat.name}</span>
                            <div className="flex items-center gap-3 shrink-0 tabular-nums">
                              <span className="text-zinc-400">{cat.qty} items</span>
                              <span className="font-semibold text-zinc-950 dark:text-white">
                                {formatINR(Number(cat.revenue))}
                              </span>
                            </div>
                          </div>
                          <div className="h-1 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                            <div style={{ width: `${barWidth}%` }} className="h-full rounded-full bg-zinc-900 dark:bg-zinc-200" />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Staff Performance */}
              <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-3">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  Staff & captain performance
                </h2>
                {(summary?.staff || []).length === 0 ? (
                  <p className="text-xs text-zinc-400 py-8 text-center">No staff sales recorded.</p>
                ) : (
                  <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {(summary?.staff || []).map((s, idx) => (
                      <div key={`${s.name}-${idx}`} className="py-3 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-semibold flex items-center justify-center text-xs">
                            {s.name.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <p className="font-medium text-zinc-950 dark:text-white">{s.name}</p>
                            <p className="text-xs text-zinc-400 capitalize tabular-nums">
                              {s.role} · {s.orders} bills · Avg {formatINR(Number(s.avg_ticket))}
                            </p>
                          </div>
                        </div>
                        <span className="font-semibold tabular-nums text-sm text-zinc-950 dark:text-white">
                          {formatINR(Number(s.sales))}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Top Tables */}
              <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 space-y-3">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  Revenue by table
                </h2>
                {(summary?.tables || []).length === 0 ? (
                  <p className="text-xs text-zinc-400 py-8 text-center">No table revenue recorded.</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {(summary?.tables || []).map(tb => (
                      <div
                        key={tb.table_id || tb.table_label}
                        className="p-3 rounded-xl border border-zinc-200/70 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/30"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-white truncate">
                            {tb.table_label}
                          </span>
                          <span className="text-xs text-zinc-400 tabular-nums">{tb.orders}×</span>
                        </div>
                        <p className="font-semibold tabular-nums text-sm text-zinc-950 dark:text-white mt-1">
                          {formatINR(Number(tb.sales))}
                        </p>
                        <span className="text-[11px] text-zinc-400 tabular-nums">
                          Avg {formatINR(Number(tb.avg_ticket))}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ────────────────────────────────────────────────────────
              TAB 3: BILLS LEDGER (Collapsible + Group By Day / Table / Payment)
              ──────────────────────────────────────────────────────── */}
          {activeTab === 'ledger' && (
            <div className="space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Group By */}
                  <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-zinc-900 rounded-lg">
                    <span className="text-[11px] text-zinc-400 px-2">Group:</span>
                    {[
                      { id: 'day', label: 'Day' },
                      { id: 'table', label: 'Table' },
                      { id: 'payment', label: 'Payment' },
                    ].map(g => (
                      <button
                        key={g.id}
                        onClick={() => {
                          setGroupBy(g.id as LedgerGroupBy)
                          setExpandedGroups({})
                        }}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          groupBy === g.id
                            ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {g.label}
                      </button>
                    ))}
                  </div>

                  {/* Payment Filter */}
                  <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-zinc-900 rounded-lg">
                    {[
                      { id: 'all', label: 'All' },
                      { id: 'upi', label: 'UPI' },
                      { id: 'cash', label: 'Cash' },
                      { id: 'card', label: 'Card' },
                    ].map(m => (
                      <button
                        key={m.id}
                        onClick={() => setPaymentFilter(m.id as any)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          paymentFilter === m.id
                            ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <button
                    onClick={() => setShowCancelled(v => !v)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      showCancelled
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400'
                        : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {showCancelled ? 'Showing voids' : 'Include voids'}
                  </button>
                </div>

                <div className="relative w-full md:w-64">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search bill # or table..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-zinc-400"
                  />
                </div>
              </div>

              {ledgerGroups.length === 0 ? (
                <div className="h-56 flex flex-col items-center justify-center text-center p-6 border border-dashed border-zinc-200 dark:border-zinc-800 rounded-2xl bg-white dark:bg-zinc-900">
                  <Receipt className="w-8 h-8 text-zinc-300 dark:text-zinc-700 mb-2" />
                  <p className="text-sm font-medium text-zinc-600 dark:text-zinc-300">No transactions recorded</p>
                  <p className="text-xs text-zinc-400 mt-0.5">Try another period or clear your filters.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {ledgerGroups.map(group => {
                    const isExpanded = !!expandedGroups[group.key]
                    return (
                      <div
                        key={group.key}
                        className="bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800/80 rounded-2xl overflow-hidden"
                      >
                        {/* Clickable Group Header */}
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.key)}
                          className={`w-full px-4 py-2.5 bg-zinc-50/70 dark:bg-zinc-950/40 ${isExpanded ? 'border-b border-zinc-100 dark:border-zinc-800' : ''} flex items-center justify-between text-xs select-none hover:bg-zinc-100/70 dark:hover:bg-zinc-900/60 transition-colors cursor-pointer`}
                        >
                          <div className="flex items-center gap-2">
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
                            )}
                            <span className="font-semibold text-zinc-950 dark:text-white">{group.title}</span>
                            <span className="text-xs text-zinc-400 tabular-nums">
                              {group.count} {group.count === 1 ? 'bill' : 'bills'}
                            </span>
                          </div>
                          <div className="flex items-center gap-4 tabular-nums">
                            {groupBy !== 'payment' && (
                              <span className="text-zinc-400 hidden sm:inline">
                                UPI {formatINR(group.upi)} · Cash {formatINR(group.cash)}
                              </span>
                            )}
                            <span className="font-semibold text-zinc-950 dark:text-white text-sm">
                              {formatINR(group.total)}
                            </span>
                          </div>
                        </button>

                        {isExpanded && (
                          <>
                            {/* Column Header */}
                            <div className="px-4 py-1.5 border-b border-zinc-100 dark:border-zinc-800/60 flex items-center justify-between text-[11px] font-medium text-zinc-400 select-none">
                              <div className="flex items-center gap-3">
                                <span className="w-12">{groupBy === 'day' ? 'Time' : 'Date'}</span>
                                <span>Bill & table</span>
                              </div>
                              <div className="flex items-center gap-3">
                                <span>Mode</span>
                                <span className="w-16 sm:w-20 text-right">Amount</span>
                              </div>
                            </div>

                            <div className="divide-y divide-zinc-100 dark:divide-zinc-800/60">
                              {group.entries.map(entry => (
                                <div
                                  key={entry.id}
                                  onClick={() => setSelectedBillId(entry.id)}
                                  className="px-4 py-2 flex items-center justify-between hover:bg-zinc-50 dark:hover:bg-zinc-800/40 transition-colors text-xs cursor-pointer"
                                >
                                  <div className="flex items-center gap-3 min-w-0">
                                    <span className="w-12 tabular-nums text-zinc-400 shrink-0">
                                      {groupBy === 'day'
                                        ? new Date(entry.dateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                                        : new Date(entry.dateTime).toLocaleDateString([], { day: '2-digit', month: 'short' })}
                                    </span>
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="font-semibold tabular-nums text-zinc-950 dark:text-white">
                                        #{entry.orderNumber}
                                      </span>
                                      <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-medium shrink-0">
                                        {entry.tableLabel}
                                      </span>
                                      <span className="text-zinc-400 truncate">
                                        {entry.itemCount} {entry.itemCount === 1 ? 'item' : 'items'}
                                      </span>
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-3 shrink-0">
                                    {entry.status === 'cancelled' ? (
                                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400">
                                        Void
                                      </span>
                                    ) : (
                                      <span className="text-[11px] font-medium uppercase px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                                        {entry.paymentMethod}
                                      </span>
                                    )}

                                    <span className={`font-semibold tabular-nums text-right w-16 sm:w-20 text-xs sm:text-sm ${
                                      entry.status === 'cancelled' ? 'line-through text-zinc-400' : 'text-zinc-950 dark:text-white'
                                    }`}>
                                      {formatINR(entry.amount)}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })}

                  {ledgerHasMore && (
                    <div className="flex justify-center pt-1">
                      <button
                        onClick={loadMoreLedger}
                        disabled={loadingMore}
                        className="px-5 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {loadingMore ? 'Loading more bills...' : 'Load more bills'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </main>
      )}

      <BillReceiptModal
        billId={selectedBillId}
        onClose={() => setSelectedBillId(null)}
      />
    </div>
  )
}
