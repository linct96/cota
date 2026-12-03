import { useMemo, useRef, useState } from 'react'
import {
  DASHBOARD_PRODUCT_META,
  WEEKDAYS_ZH,
  formatDotDate,
  formatInt,
  parseLocalDate,
} from './dashboard-aggregation'
import type { DayAggregate } from './dashboard-aggregation'

interface DashboardHeatmapProps {
  days: DayAggregate[]
  selectedStart: number
  selectedEnd: number
  onSelectRange: (startIdx: number, endIdx: number) => void
  onResetDefault: () => void
}

const WEEKDAY_ROWS: [number, string][] = [
  [0, '一'],
  [2, '三'],
  [4, '五'],
  [6, '日'],
]

const HEAT_LEVEL_STARTS = [0, 1, 20_000_000, 50_000_000, 100_000_000]

function computeHeatLevel(value: number): number {
  return HEAT_LEVEL_STARTS.reduce((level, start, index) => (value >= start ? index : level), 0)
}

export function DashboardHeatmap({
  days,
  selectedStart,
  selectedEnd,
  onSelectRange,
  onResetDefault,
}: DashboardHeatmapProps) {
  const [hovered, setHovered] = useState<{
    day: DayAggregate
    left: number
    top: number
    below: boolean
  } | null>(null)
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([])

  const layout = useMemo(() => {
    if (!days.length) {
      return {
        cells: [] as { day: DayAggregate; row: number; col: number }[],
        months: [] as { label: string; col: number }[],
      }
    }
    const firstDate = parseLocalDate(days[0].date)
    const offset = (firstDate.getDay() + 6) % 7
    const cells: { day: DayAggregate; row: number; col: number }[] = []
    const months: { label: string; col: number }[] = []
    let lastMonth = -1

    for (let i = 0; i < days.length; i++) {
      const day = days[i]
      const row = (offset + i) % 7
      const col = Math.floor((offset + i) / 7) + 2
      cells.push({ day, row, col })
      const dateObj = parseLocalDate(day.date)
      const month = dateObj.getMonth()
      if (lastMonth === month) continue
      lastMonth = month
      if (i < days.length - 6 && (i !== 0 || dateObj.getDate() <= 20)) {
        months.push({ label: `${month + 1}月`, col })
      }
    }

    // The first, partial month can be too close to the next label at minimum grid width.
    if (months.length > 1 && months[1].col - months[0].col < 3) {
      months.shift()
    }

    return { cells, months }
  }, [days])

  const openTooltip = (day: DayAggregate, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    const below = rect.top < 110
    setHovered({
      day,
      left: Math.max(120, Math.min(window.innerWidth - 120, rect.left + rect.width / 2)),
      top: below ? rect.bottom + 8 : rect.top - 8,
      below,
    })
  }

  return (
    <div className="dashboard-heatmap">
      <div className="dashboard-heatmap-legend" aria-label="Token 消耗色阶">
        <span className="dashboard-heatmap-legend-label">少</span>
        {HEAT_LEVEL_STARTS.map((start, level) => (
          <i
            key={start}
            className="dashboard-heatmap-swatch"
            data-level={level}
            aria-hidden="true"
          />
        ))}
        <span className="dashboard-heatmap-legend-label">多</span>
      </div>

      <div className="dashboard-heatmap-scroll" onScroll={() => setHovered(null)}>
        <div className="dashboard-heatmap-grid" aria-label="过去 52 周每日 Token 总量">
          {WEEKDAY_ROWS.map(([row, label]) => (
            <span
              key={label}
              className="dashboard-heatmap-weekday"
              style={{ gridArea: `${row + 2} / 1` }}
              aria-hidden="true"
            >
              {label}
            </span>
          ))}

          {layout.months.map((month) => (
            <span
              key={`${month.label}-${month.col}`}
              className="dashboard-heatmap-month"
              style={{ gridArea: `1 / ${month.col}` }}
              aria-hidden="true"
            >
              {month.label}
            </span>
          ))}

          {layout.cells.map(({ day, row, col }) => {
            const level = computeHeatLevel(day.total)
            const isSelectedDay = selectedStart === day.index && selectedEnd === day.index

            return (
              <button
                key={day.date}
                ref={(el) => {
                  cellRefs.current[day.index] = el
                }}
                type="button"
                className="dashboard-heatmap-cell"
                style={{ gridArea: `${row + 2} / ${col}` }}
                data-level={level}
                aria-pressed={isSelectedDay}
                aria-label={`${formatDotDate(day.date)} ${WEEKDAYS_ZH[day.weekday]}，${formatInt(day.total)} Token`}
                tabIndex={day.index === selectedEnd ? 0 : -1}
                onClick={() => {
                  if (isSelectedDay) {
                    onResetDefault()
                  } else {
                    onSelectRange(day.index, day.index)
                  }
                }}
                onPointerEnter={(event) => openTooltip(day, event.currentTarget)}
                onPointerLeave={() => setHovered(null)}
                onFocus={(event) => openTooltip(day, event.currentTarget)}
                onBlur={() => setHovered(null)}
                onKeyDown={(event) => {
                  const delta =
                    event.key === 'ArrowRight'
                      ? 7
                      : event.key === 'ArrowLeft'
                        ? -7
                        : event.key === 'ArrowUp'
                          ? -1
                          : event.key === 'ArrowDown'
                            ? 1
                            : 0
                  if (delta) {
                    event.preventDefault()
                    const nextIdx = Math.max(0, Math.min(days.length - 1, day.index + delta))
                    cellRefs.current[nextIdx]?.focus()
                  }
                }}
              />
            )
          })}
        </div>
      </div>

      {hovered && (
        <div
          className="dashboard-float-tooltip"
          role="tooltip"
          data-below={hovered.below ? 'true' : undefined}
          style={{ left: hovered.left, top: hovered.top }}
        >
          <div className="dashboard-float-tooltip-date tabular-nums">
            {`${formatDotDate(hovered.day.date)} · ${WEEKDAYS_ZH[hovered.day.weekday]}`}
          </div>
          <div className="dashboard-float-tooltip-value tabular-nums">
            {`${formatInt(hovered.day.total)} Token`}
          </div>
          <div className="dashboard-float-tooltip-meta tabular-nums">
            <span>{`${formatInt(hovered.day.turns)} 轮`}</span>
            <span>
              {hovered.day.total > 0 && hovered.day.topProduct
                ? `${DASHBOARD_PRODUCT_META[hovered.day.topProduct].name} ${Math.round((hovered.day.topProductTokens / hovered.day.total) * 100)}%`
                : '无活动'}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
