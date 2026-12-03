import { useCallback, useEffect, useMemo, useState } from 'react'
import { Antigravity, ClaudeCode, Grok, OpenAI, Pi } from '@lobehub/icons'
import { format } from 'date-fns'
import {
  CalendarDays,
  ListFilter,
  LoaderCircle,
  PanelRight,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import type { DateRange } from 'react-day-picker'
import { zhCN } from 'react-day-picker/locale'
import { unwrap } from '../../../../../shared/contracts'
import type { UsageDashboard, UsageProduct } from '../../../../../shared/usage-analytics'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DashboardBreakdownTable } from './DashboardBreakdownTable'
import { DashboardHeatmap } from './DashboardHeatmap'
import { DashboardKpiPanel, DashboardTtftInspector } from './DashboardKpiPanel'
import { DashboardQuotaRail } from './DashboardQuotaRail'
import { DashboardTrendChart } from './DashboardTrendChart'
import {
  DASHBOARD_PRODUCTS,
  DASHBOARD_PRODUCT_META,
  aggregateDashboardRange,
  buildBreakdownRows,
  buildFilteredDays,
  parseLocalDate,
  resolveCustomBounds,
  resolvePresetBounds,
} from './dashboard-aggregation'
import type { DashboardDimension, DashboardPreset } from './dashboard-aggregation'

const DEFAULT_PRESET = '1d'

const QUICK_PRESETS: { value: Exclude<DashboardPreset, 'custom'>; label: string }[] = [
  { value: '1d', label: '今天' },
  { value: '7d', label: '近一周' },
  { value: '30d', label: '近一月' },
]

const PRODUCT_ICONS = {
  agy: Antigravity,
  claude: ClaudeCode,
  codex: OpenAI,
  grok: Grok,
  pi: Pi,
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '无法读取仪表盘统计数据。'

function formatCompactRange(startDate?: string, endDate?: string) {
  if (!startDate || !endDate) return '日期范围'
  const start = parseLocalDate(startDate)
  const end = parseLocalDate(endDate)
  if (startDate === endDate) return format(start, 'MM/dd')
  if (start.getFullYear() === end.getFullYear()) {
    return `${format(start, 'MM/dd')} – ${format(end, 'MM/dd')}`
  }
  return `${format(start, 'yy/MM/dd')} – ${format(end, 'yy/MM/dd')}`
}

export function DashboardPage() {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    revision: number
    data?: UsageDashboard
    error?: string
  }>()

  const [selection, setSelection] = useState<
    Exclude<DashboardPreset, 'custom'> | { startDate: string; endDate: string }
  >(DEFAULT_PRESET)
  const preset = typeof selection === 'string' ? selection : 'custom'
  const customRange = typeof selection === 'string' ? null : selection
  const [activeProducts, setActiveProducts] = useState<Set<UsageProduct>>(
    () => new Set(DASHBOARD_PRODUCTS),
  )
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [draftRange, setDraftRange] = useState<DateRange>()
  const [dimension, setDimension] = useState<DashboardDimension>('agent')
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false)

  const loading = result?.revision !== revision
  const dashboard = result?.data
  const error = result?.revision === revision ? result.error : undefined

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const data = unwrap(await window.desktop.usageAnalytics.queryDashboard())
        if (!cancelled) setResult({ revision, data })
      } catch (caught) {
        if (!cancelled) {
          setResult((prev) => ({
            revision,
            data: prev?.data,
            error: errorMessage(caught),
          }))
        }
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [revision])

  const bounds = useMemo(() => {
    if (!dashboard?.days.length) return null
    return typeof selection === 'string'
      ? resolvePresetBounds(selection, dashboard.days)
      : resolveCustomBounds(dashboard.days, selection.startDate, selection.endDate)
  }, [dashboard, selection])

  const filteredDays = useMemo(
    () => (dashboard ? buildFilteredDays(dashboard, activeProducts) : []),
    [activeProducts, dashboard],
  )

  const rangeAggregate = useMemo(
    () =>
      dashboard && bounds
        ? aggregateDashboardRange(
            dashboard,
            filteredDays,
            activeProducts,
            bounds.startIdx,
            bounds.endIdx,
          )
        : null,
    [activeProducts, bounds, dashboard, filteredDays],
  )

  const breakdownRows = useMemo(
    () =>
      dashboard && bounds
        ? buildBreakdownRows(dashboard, activeProducts, bounds.startIdx, bounds.endIdx, dimension)
        : [],
    [activeProducts, bounds, dashboard, dimension],
  )

  const handleSelectCustomRange = useCallback(
    (start: number, end: number) => {
      const startDate = dashboard?.days[Math.min(start, end)]?.date
      const endDate = dashboard?.days[Math.max(start, end)]?.date
      if (startDate && endDate) setSelection({ startDate, endDate })
    },
    [dashboard],
  )

  const handleResetDefault = useCallback(() => {
    setSelection(DEFAULT_PRESET)
  }, [])

  const handleResetFilters = useCallback(() => {
    handleResetDefault()
    setActiveProducts(new Set(DASHBOARD_PRODUCTS))
  }, [handleResetDefault])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !calendarOpen &&
        preset === 'custom' &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement)
      ) {
        handleResetDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [calendarOpen, handleResetDefault, preset])

  const setProductChecked = useCallback((product: UsageProduct, checked: boolean) => {
    setActiveProducts((prev) => {
      const next = new Set(prev)
      if (checked) next.add(product)
      else next.delete(product)
      return next
    })
  }, [])

  const focusSingleProduct = useCallback((product: UsageProduct) => {
    setActiveProducts((prev) => {
      if (prev.size === 1 && prev.has(product)) return new Set(DASHBOARD_PRODUCTS)
      return new Set([product])
    })
  }, [])

  const allAgentsActive = activeProducts.size === DASHBOARD_PRODUCTS.length
  const hasActiveFilter = preset !== DEFAULT_PRESET || !allAgentsActive
  const filterButtonLabel = allAgentsActive
    ? '全部 Agent'
    : activeProducts.size === 1
      ? DASHBOARD_PRODUCT_META[[...activeProducts][0]].name
      : `${activeProducts.size} 个 Agent`

  const selectedStartDate =
    (bounds ? dashboard?.days[bounds.startIdx]?.date : undefined) ?? customRange?.startDate
  const selectedEndDate =
    (bounds ? dashboard?.days[bounds.endIdx]?.date : undefined) ?? customRange?.endDate
  const fullDateRangeLabel =
    !selectedStartDate || !selectedEndDate
      ? '日期范围'
      : selectedStartDate === selectedEndDate
        ? selectedStartDate
        : `${selectedStartDate} 至 ${selectedEndDate}`
  const compactDateRangeLabel = formatCompactRange(selectedStartDate, selectedEndDate)

  const handleCalendarOpenChange = (open: boolean) => {
    if (open && selectedStartDate && selectedEndDate) {
      setDraftRange({
        from: parseLocalDate(selectedStartDate),
        to: parseLocalDate(selectedEndDate),
      })
    }
    setCalendarOpen(open)
  }

  const handleCalendarSelect = (range: DateRange | undefined) => {
    setDraftRange(range)
    if (!dashboard || !range?.from || !range.to) return
    const startDate = format(range.from, 'yyyy-MM-dd')
    const endDate = format(range.to, 'yyyy-MM-dd')
    if (startDate < dashboard.startDate || endDate > dashboard.endDate) return
    setSelection({ startDate, endDate })
    setCalendarOpen(false)
  }

  return (
    <section className="dashboard-page flex min-h-0 flex-1 flex-col" aria-label="仪表盘">
      <div className="dashboard-workbench-container min-h-0 flex-1">
        <div
          className="dashboard-workbench-split"
          data-inspector-collapsed={inspectorCollapsed ? 'true' : undefined}
        >
          <div className="dashboard-canvas-column">
            <header className="dashboard-header flex shrink-0 flex-col gap-3 px-5 pt-5 pb-3">
              <div className="dashboard-header-title-row flex items-center justify-between gap-3">
                <h2 className="dashboard-title text-lg font-semibold">仪表盘</h2>
                <div className="dashboard-header-page-actions flex items-center gap-1">
                  <Button
                    className="dashboard-refresh-button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新仪表盘统计"
                    title="刷新统计"
                    disabled={loading}
                    onClick={() => setRevision((value) => value + 1)}
                  >
                    <RefreshCw
                      className={
                        loading ? 'dashboard-refresh-icon animate-spin' : 'dashboard-refresh-icon'
                      }
                      aria-hidden="true"
                    />
                  </Button>
                  <Button
                    className="dashboard-inspector-toggle"
                    variant={inspectorCollapsed ? 'ghost' : 'secondary'}
                    size="icon-sm"
                    aria-label={inspectorCollapsed ? '展开状态检查器' : '折叠状态检查器'}
                    title={inspectorCollapsed ? '展开状态栏' : '折叠状态栏'}
                    aria-pressed={!inspectorCollapsed}
                    onClick={() => setInspectorCollapsed((prev) => !prev)}
                  >
                    <PanelRight className="dashboard-inspector-toggle-icon" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <div className="dashboard-header-filter-row flex flex-wrap items-center justify-between gap-2">
                <div className="dashboard-header-time-controls flex flex-wrap items-center gap-2">
                  <ToggleGroup
                    className="dashboard-preset-group"
                    value={preset === 'custom' ? [] : [preset]}
                    variant="outline"
                    size="sm"
                    spacing={0}
                    aria-label="统计时间预设"
                    onValueChange={(values) => {
                      const next = QUICK_PRESETS.find(({ value }) => value === values[0])?.value
                      if (next) setSelection(next)
                    }}
                  >
                    {QUICK_PRESETS.map((item) => (
                      <ToggleGroupItem
                        key={item.value}
                        className="dashboard-preset-option"
                        value={item.value}
                      >
                        {item.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>

                  <Popover open={calendarOpen} onOpenChange={handleCalendarOpenChange}>
                    <PopoverTrigger
                      render={
                        <Button
                          className="dashboard-date-range-trigger tabular-nums"
                          variant={preset === 'custom' ? 'secondary' : 'outline'}
                          size="sm"
                          disabled={!selectedStartDate}
                          title={fullDateRangeLabel}
                          aria-label={`选择日期范围：${fullDateRangeLabel}`}
                        />
                      }
                    >
                      <CalendarDays data-icon="inline-start" aria-hidden="true" />
                      {compactDateRangeLabel}
                    </PopoverTrigger>
                    {dashboard && (
                      <PopoverContent
                        className="dashboard-date-range-popover w-auto p-0"
                        align="start"
                        aria-label="选择日期范围"
                      >
                        <Calendar
                          className="dashboard-date-range-calendar"
                          mode="range"
                          locale={zhCN}
                          numberOfMonths={2}
                          defaultMonth={
                            selectedStartDate ? parseLocalDate(selectedStartDate) : undefined
                          }
                          startMonth={parseLocalDate(dashboard.startDate)}
                          endMonth={parseLocalDate(dashboard.endDate)}
                          disabled={{
                            before: parseLocalDate(dashboard.startDate),
                            after: parseLocalDate(dashboard.endDate),
                          }}
                          required
                          resetOnSelect
                          selected={draftRange}
                          onSelect={handleCalendarSelect}
                        />
                      </PopoverContent>
                    )}
                  </Popover>
                  {hasActiveFilter && (
                    <Button
                      className="dashboard-filter-reset text-app-muted-foreground"
                      variant="ghost"
                      size="sm"
                      onClick={handleResetFilters}
                    >
                      <RotateCcw className="size-3" data-icon="inline-start" aria-hidden="true" />
                      重置
                    </Button>
                  )}
                </div>

                <div className="dashboard-header-scope-controls flex flex-wrap items-center gap-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          className="dashboard-agent-filter-trigger"
                          variant={allAgentsActive ? 'outline' : 'secondary'}
                          size="sm"
                          aria-label={`按 Agent 筛选：${filterButtonLabel}`}
                        />
                      }
                    >
                      <ListFilter
                        className="size-3.5"
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      <span className="dashboard-agent-filter-label">{filterButtonLabel}</span>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      className="dashboard-agent-filter-menu min-w-44"
                      align="end"
                    >
                      <DropdownMenuGroup className="dashboard-agent-filter-group">
                        <DropdownMenuCheckboxItem
                          className="dashboard-agent-filter-all"
                          checked={allAgentsActive}
                          closeOnClick={false}
                          onCheckedChange={(checked) =>
                            setActiveProducts(new Set(checked ? DASHBOARD_PRODUCTS : []))
                          }
                        >
                          全部 Agent
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuSeparator />
                        {DASHBOARD_PRODUCTS.map((product) => {
                          const Icon = PRODUCT_ICONS[product]
                          return (
                            <DropdownMenuCheckboxItem
                              key={product}
                              className="dashboard-agent-filter-item"
                              checked={activeProducts.has(product)}
                              closeOnClick={false}
                              onCheckedChange={(checked) => setProductChecked(product, checked)}
                            >
                              <Icon className="size-3.5" aria-hidden="true" />
                              <span>{DASHBOARD_PRODUCT_META[product].name}</span>
                            </DropdownMenuCheckboxItem>
                          )
                        })}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </header>

            <ScrollArea
              className="dashboard-main-canvas"
              viewportProps={{ className: 'dashboard-main-viewport' }}
              aria-busy={loading}
            >
              {error && (
                <Alert className="dashboard-error mt-4" variant="destructive">
                  <AlertDescription className="dashboard-error-message">{error}</AlertDescription>
                </Alert>
              )}

              {loading && !dashboard ? (
                <output
                  className="dashboard-loading-box grid min-h-72 place-items-center"
                  aria-label="正在汇总全量 Agent 统计"
                >
                  <LoaderCircle
                    className="size-5 animate-spin text-muted-foreground"
                    aria-hidden="true"
                  />
                </output>
              ) : bounds && rangeAggregate ? (
                <>
                  <DashboardKpiPanel aggregate={rangeAggregate} />

                  <section
                    className="dashboard-section dashboard-timeline-section"
                    aria-label="区间趋势与年度时间轴"
                  >
                    <DashboardTrendChart
                      daily={rangeAggregate.daily}
                      hourly={rangeAggregate.hourly}
                      daysCount={rangeAggregate.daysCount}
                      onDrillRange={handleSelectCustomRange}
                    />
                    <div className="dashboard-timeline-scrubber">
                      <DashboardHeatmap
                        days={filteredDays}
                        selectedStart={bounds.startIdx}
                        selectedEnd={bounds.endIdx}
                        onSelectRange={handleSelectCustomRange}
                        onResetDefault={handleResetDefault}
                      />
                    </div>
                  </section>

                  <DashboardBreakdownTable
                    rows={breakdownRows}
                    totalTokens={rangeAggregate.total}
                    dimension={dimension}
                    activeProducts={activeProducts}
                    onDimensionChange={setDimension}
                    onToggleProduct={focusSingleProduct}
                  />
                </>
              ) : customRange && dashboard ? (
                <Alert className="dashboard-range-unavailable mt-4">
                  <AlertDescription className="dashboard-range-unavailable-message">
                    所选日期已超出可统计范围，请重新选择。
                  </AlertDescription>
                </Alert>
              ) : null}
            </ScrollArea>
          </div>

          {!inspectorCollapsed && (
            <aside className="dashboard-inspector" aria-label="状态检查器">
              <DashboardQuotaRail />
              {rangeAggregate && <DashboardTtftInspector aggregate={rangeAggregate} />}
            </aside>
          )}
        </div>
      </div>
    </section>
  )
}
