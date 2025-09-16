"use client"

import { useEffect, useRef, useState } from "react"
import { createChart, CrosshairMode } from "lightweight-charts"

export default function TradingChart() {
  const containerRef = useRef(null)
  const chartRef = useRef(null)
  const candleSeriesRef = useRef(null)
  const volumeSeriesRef = useRef(null)
  const tooltipRef = useRef(null)

  // Timeframe + data caches
  const [timeframe, setTimeframe] = useState("1m")
  const [offsetHours, setOffsetHours] = useState(4) // default +4h to fix your reported -4h lag
  const [pendingOffset, setPendingOffset] = useState(4)
  const originalDataRef = useRef({ candles: [], volumes: [] })
  const aggregatesRef = useRef(new Map())
  const csvTextRef = useRef(null)

  // Drawing tools
  const [drawMode, setDrawMode] = useState("none") // 'none' | 'hline' | 'trend'
  const drawModeRef = useRef("none")
  drawModeRef.current = drawMode
  const linesRef = useRef([]) // array of { type: 'hline'|'trend', series, anchors? }
  const pendingTrendRef = useRef(null) // { p1: { time, price } }

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Format a UTC epoch (seconds) into New York time
  const formatNYFromEpoch = (epochSeconds, includeDate = true) => {
    const dt = new Date(epochSeconds * 1000)
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: includeDate ? "numeric" : undefined,
      month: includeDate ? "2-digit" : undefined,
      day: includeDate ? "2-digit" : undefined,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    return fmt.format(dt).replace(",", "")
  }

  // Robust CSV parser for format:
  // YYYY.MM.DD,HH:MM,Open,High,Low,Close,Volume
  const parseCSV = (text, offsetHrs = 0) => {
    const normalized = text.replace(/\r/g, "\n")
    const recordRegex =
      /\b(\d{4}\.\d{2}\.\d{2}),(\d{2}:\d{2}),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+)\b/g

    const matches = []
    let m
    while ((m = recordRegex.exec(normalized)) !== null) matches.push(m)

    const rows =
      matches.length > 0
        ? matches.map((m) => m.slice(1))
        : normalized
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .map((line) => line.split(","))
            .filter((cols) => cols.length >= 7 && /^\d{4}\.\d{2}\.\d{2}$/.test(cols[0]))

    const candles = []
    const volumes = []
    const offsetSec = Math.round(offsetHrs * 3600)

    for (const cols of rows) {
      const [dateStr, timeStr, oStr, hStr, lStr, cStr, vStr] = cols
      const [yyyy, mm, dd] = dateStr.split(".").map((x) => Number.parseInt(x, 10))
      const [HH, MM] = timeStr.split(":").map((x) => Number.parseInt(x, 10))
      const baseEpoch = Math.floor(Date.UTC(yyyy, mm - 1, dd, HH, MM, 0) / 1000)
      const epochSeconds = baseEpoch + offsetSec

      const open = Number.parseFloat(oStr)
      const high = Number.parseFloat(hStr)
      const low = Number.parseFloat(lStr)
      const close = Number.parseFloat(cStr)
      const volume = Number.isNaN(Number.parseInt(vStr, 10)) ? 0 : Number.parseInt(vStr, 10)

      if (
        !Number.isFinite(epochSeconds) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close)
      ) {
        continue
      }

      candles.push({ time: epochSeconds, open, high, low, close })
      volumes.push({
        time: epochSeconds,
        value: volume,
        color: close >= open ? "rgba(22,163,74,0.6)" : "rgba(220,38,38,0.6)",
      })
    }

    candles.sort((a, b) => a.time - b.time)
    volumes.sort((a, b) => a.time - b.time)
    return { candles, volumes }
  }

  const bucketStartUTC = (t, bucketSec) => Math.floor(t / bucketSec) * bucketSec

  const resample = (candles, volumes, tf) => {
    if (tf === "1m") return { candles, volumes }
    if (tf === "1D") {
      // daily buckets at UTC midnight
      const daySec = 86400
      const byBucket = new Map()
      for (const c of candles) {
        const b = bucketStartUTC(c.time, daySec)
        const rec = byBucket.get(b)
        if (!rec) {
          byBucket.set(b, { open: c.open, high: c.high, low: c.low, close: c.close, time: b })
        } else {
          rec.high = Math.max(rec.high, c.high)
          rec.low = Math.min(rec.low, c.low)
          rec.close = c.close
        }
      }
      const byBucketVol = new Map()
      for (const v of volumes) {
        const b = bucketStartUTC(v.time, daySec)
        byBucketVol.set(b, (byBucketVol.get(b) || 0) + (v.value || 0))
      }
      const outC = Array.from(byBucket.values()).sort((a, b) => a.time - b.time)
      const outV = outC.map((c) => ({
        time: c.time,
        value: byBucketVol.get(c.time) || 0,
        color: c.close >= c.open ? "rgba(22,163,74,0.6)" : "rgba(220,38,38,0.6)",
      }))
      return { candles: outC, volumes: outV }
    }

    const tfMap = { "2m": 120, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400 }
    const bucketSec = tfMap[tf]
    if (!bucketSec) return { candles, volumes }

    const byBucket = new Map()
    for (const c of candles) {
      const b = bucketStartUTC(c.time, bucketSec)
      const rec = byBucket.get(b)
      if (!rec) {
        byBucket.set(b, { open: c.open, high: c.high, low: c.low, close: c.close, time: b })
      } else {
        rec.high = Math.max(rec.high, c.high)
        rec.low = Math.min(rec.low, c.low)
        rec.close = c.close
      }
    }
    const byBucketVol = new Map()
    for (const v of volumes) {
      const b = bucketStartUTC(v.time, bucketSec)
      byBucketVol.set(b, (byBucketVol.get(b) || 0) + (v.value || 0))
    }
    const outC = Array.from(byBucket.values()).sort((a, b) => a.time - b.time)
    const outV = outC.map((c) => ({
      time: c.time,
      value: byBucketVol.get(c.time) || 0,
      color: c.close >= c.open ? "rgba(22,163,74,0.6)" : "rgba(220,38,38,0.6)",
    }))
    return { candles: outC, volumes: outV }
  }

  const getAggregated = (tf) => {
    const key = `${tf}:${offsetHours}`
    if (aggregatesRef.current.has(key)) return aggregatesRef.current.get(key)
    const agg = resample(originalDataRef.current.candles, originalDataRef.current.volumes, tf)
    aggregatesRef.current.set(key, agg)
    return agg
  }

  useEffect(() => {
    let chart
    let resizeObserver

    const init = async () => {
      try {
        setLoading(true)
        if (!csvTextRef.current) {
          const res = await fetch("/GBPUSD-July.csv", { cache: "no-store" })
          if (!res.ok) throw new Error(`Failed to fetch /data_01.csv: ${res.status}`)
          csvTextRef.current = await res.text()
        }

        const { candles, volumes } = parseCSV(csvTextRef.current, offsetHours)
        if (candles.length === 0) throw new Error("No valid rows parsed from CSV")

        originalDataRef.current = { candles, volumes }
        aggregatesRef.current.clear()

        const container = containerRef.current
        if (!container) return

        chart = createChart(container, {
          autoSize: true,
          layout: {
            background: { color: "transparent" },
            textColor: getComputedStyle(document.documentElement).getPropertyValue("--foreground") || "#0f172a",
          },
          rightPriceScale: { borderVisible: false },
          crosshair: { mode: CrosshairMode.Normal },
          grid: {
            vertLines: { color: "rgba(148, 163, 184, 0.2)" },
            horzLines: { color: "rgba(148, 163, 184, 0.2)" },
          },
          timeScale: {
            timeVisible: true,
            secondsVisible: false,
            borderVisible: true,
            rightOffset: 12,
            barSpacing: 8,
            tickMarkFormatter: (time) => {
              const epoch = typeof time === "number" ? time : Date.UTC(time.year, time.month - 1, time.day) / 1000
              return formatNYFromEpoch(epoch, false)
            },
          },
          localization: {
            timeFormatter: (time) => {
              const epoch = typeof time === "number" ? time : Date.UTC(time.year, time.month - 1, time.day) / 1000
              return formatNYFromEpoch(epoch, true)
            },
          },
        })
        chartRef.current = chart

        const candleSeries = chart.addCandlestickSeries({
          upColor: "#16a34a",
          downColor: "#dc2626",
          wickUpColor: "#16a34a",
          wickDownColor: "#dc2626",
          borderUpColor: "#16a34a",
          borderDownColor: "#dc2626",
        })
        candleSeriesRef.current = candleSeries

        const volumeSeries = chart.addHistogramSeries({
          priceFormat: { type: "volume" },
          priceScaleId: "",
          base: 0,
          color: "rgba(148, 163, 184, 0.6)",
          scaleMargins: { top: 0.8, bottom: 0 },
        })
        volumeSeriesRef.current = volumeSeries

        // Set initial timeframe data
        const initial = getAggregated(timeframe)
        candleSeries.setData(initial.candles)
        volumeSeries.setData(initial.volumes)
        chart.timeScale().fitContent()

        // Tooltip
        const tooltip = document.createElement("div")
        tooltipRef.current = tooltip
        Object.assign(tooltip.style, {
          position: "absolute",
          zIndex: 50,
          left: "12px",
          top: "12px",
          background: "rgba(17, 24, 39, 0.9)",
          color: "white",
          padding: "8px 10px",
          borderRadius: "6px",
          fontSize: "12px",
          lineHeight: "1.25",
          pointerEvents: "none",
          boxShadow: "0 2px 10px rgba(0,0,0,0.2)",
          display: "none",
        })
        container.style.position = "relative"
        container.appendChild(tooltip)

        const updateTooltip = (param) => {
          if (!param || !param.time || !param.point) {
            tooltip.style.display = "none"
            return
          }
          const data = param.seriesData.get(candleSeries)
          if (!data) {
            tooltip.style.display = "none"
            return
          }
          const { open, high, low, close } = data
          const epoch =
            typeof param.time === "number"
              ? param.time
              : Date.UTC(param.time.year, param.time.month - 1, param.time.day) / 1000
          const when = formatNYFromEpoch(epoch, true)

          const isUp = close >= open
          const color = isUp ? "#16a34a" : "#dc2626"

          tooltip.innerHTML = `
            <div style="font-weight:600; margin-bottom:4px;">${when} <span style="opacity:.8;">(New York)</span></div>
            <div>O: <span style="color:${color}">${open?.toFixed(6)}</span></div>
            <div>H: <span style="color:${color}">${high?.toFixed(6)}</span></div>
            <div>L: <span style="color:${color}">${low?.toFixed(6)}</span></div>
            <div>C: <span style="color:${color}">${close?.toFixed(6)}</span></div>
          `
          tooltip.style.display = "block"

          const { x, y } = param.point
          const rect = container.getBoundingClientRect()
          const tooltipRect = tooltip.getBoundingClientRect()
          let left = x + 12
          let top = y + 12
          if (left + tooltipRect.width > rect.width) left = x - tooltipRect.width - 12
          if (top + tooltipRect.height > rect.height) top = y - tooltipRect.height - 12
          tooltip.style.left = `${left}px`
          tooltip.style.top = `${top}px`
        }
        chart.subscribeCrosshairMove(updateTooltip)

        // Drawing tools: handle clicks
        const onClick = (param) => {
          if (!param || !param.point || !param.time) return
          const cs = candleSeriesRef.current
          if (!cs) return
          const y = param.point.y
          const priceScale = cs.priceScale()
          if (!priceScale) return
          const price = priceScale.coordinateToPrice ? priceScale.coordinateToPrice(y) : undefined
          if (!Number.isFinite(price)) return

          const time =
            typeof param.time === "number"
              ? param.time
              : Math.floor(Date.UTC(param.time.year, param.time.month - 1, param.time.day) / 1000)

          if (drawModeRef.current === "hline") {
            // Horizontal line across visible range
            const line = chart.addLineSeries({
              color: "#94a3b8",
              lineWidth: 1,
            })
            // Cover entire data domain for current timeframe
            const data = getAggregated(timeframe).candles
            const tStart = data.length ? data[0].time : time
            const tEnd = data.length ? data[data.length - 1].time : time + 60
            line.setData([
              { time: tStart, value: price },
              { time: tEnd, value: price },
            ])
            linesRef.current.push({ type: "hline", series: line, price })
          } else if (drawModeRef.current === "trend") {
            if (!pendingTrendRef.current) {
              pendingTrendRef.current = { p1: { time, price } }
            } else {
              const p1 = pendingTrendRef.current.p1
              const line = chart.addLineSeries({
                color: "#60a5fa",
                lineWidth: 1.5,
              })
              line.setData([
                { time: p1.time, value: p1.price },
                { time, value: price },
              ])
              linesRef.current.push({ type: "trend", series: line, p1, p2: { time, price } })
              pendingTrendRef.current = null
            }
          }
        }
        chart.subscribeClick(onClick)

        // Keep chart responsive
        resizeObserver = new ResizeObserver((entries) => {
          if (!chart) return
          const { width, height } = entries[0].contentRect
          chart.applyOptions({ width, height })
          if (tooltip) {
            tooltip.style.left = "12px"
            tooltip.style.top = "12px"
          }
        })
        resizeObserver.observe(container)

        setLoading(false)
      } catch (err) {
        setError(err?.message || "Failed to load chart")
        setLoading(false)
      }
    }

    init()

    return () => {
      if (resizeObserver && containerRef.current) resizeObserver.unobserve(containerRef.current)
      if (tooltipRef.current && containerRef.current) {
        try {
          containerRef.current.removeChild(tooltipRef.current)
        } catch {}
      }
      // remove drawing series
      for (const l of linesRef.current) {
        try {
          l.series && l.series.remove()
        } catch {}
      }
      linesRef.current = []
      pendingTrendRef.current = null
      if (chartRef.current) {
        chartRef.current.remove()
        chartRef.current = null
      }
    }
  }, [offsetHours])

  useEffect(() => {
    const cs = candleSeriesRef.current
    const vs = volumeSeriesRef.current
    if (!cs || !vs) return
    const { candles, volumes } = getAggregated(timeframe)
    cs.setData(candles)
    vs.setData(volumes)
    chartRef.current?.timeScale().fitContent()
    // update any horizontal lines to cover new range
    const data = candles
    const tStart = data.length ? data[0].time : undefined
    const tEnd = data.length ? data[data.length - 1].time : undefined
    if (tStart && tEnd) {
      for (const item of linesRef.current) {
        if (item.type === "hline" && item.series && Number.isFinite(item.price)) {
          item.series.setData([
            { time: tStart, value: item.price },
            { time: tEnd, value: item.price },
          ])
        }
      }
    }
  }, [timeframe])

  if (error) {
    return <div className="rounded-md border border-red-300 bg-red-50 text-red-700 p-3">Error: {error}</div>
  }

  const TFs = ["1m", "2m", "5m", "15m", "1h", "4h", "1D"]

  const clearLast = () => {
    const last = linesRef.current.pop()
    if (last && last.series) {
      try {
        last.series.remove()
      } catch {}
    }
  }

  const clearAll = () => {
    for (const l of linesRef.current) {
      try {
        l.series.remove()
      } catch {}
    }
    linesRef.current = []
    pendingTrendRef.current = null
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Header row: timezone, timeframe, tools, offset */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
        <div className="text-sm text-muted-foreground">
          Timezone: <span className="font-medium text-foreground">New York (America/New_York)</span>
          {loading ? <span className="ml-2">Loading chart...</span> : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Timeframes */}
          <div className="flex items-center gap-1">
            {TFs.map((tf) => (
              <button
                key={tf}
                onClick={() => setTimeframe(tf)}
                className={`px-2 py-1 rounded border text-xs ${
                  timeframe === tf ? "bg-foreground text-background" : "bg-background text-foreground"
                }`}
                aria-pressed={timeframe === tf}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Drawing tools */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => setDrawMode((m) => (m === "hline" ? "none" : "hline"))}
              className={`px-2 py-1 rounded border text-xs ${
                drawMode === "hline" ? "bg-foreground text-background" : "bg-background text-foreground"
              }`}
              aria-pressed={drawMode === "hline"}
              title="Horizontal line"
            >
              H-Line
            </button>
            <button
              onClick={() => {
                // toggling trend mode clears pending anchor to avoid confusion
                setDrawMode((m) => (m === "trend" ? "none" : "trend"))
                pendingTrendRef.current = null
              }}
              className={`px-2 py-1 rounded border text-xs ${
                drawMode === "trend" ? "bg-foreground text-background" : "bg-background text-foreground"
              }`}
              aria-pressed={drawMode === "trend"}
              title="Trendline"
            >
              Trend
            </button>
            <button onClick={clearLast} className="px-2 py-1 rounded border text-xs" title="Remove last drawing">
              Undo
            </button>
            <button onClick={clearAll} className="px-2 py-1 rounded border text-xs" title="Clear all drawings">
              Clear
            </button>
          </div>

          {/* CSV TZ offset control */}
          <div className="flex items-center gap-1">
            <label className="text-xs text-muted-foreground" htmlFor="offset">
              CSV TZ offset (h)
            </label>
            <input
              id="offset"
              type="number"
              step="1"
              className="px-2 py-1 rounded border text-xs w-16 bg-background text-foreground"
              value={pendingOffset}
              onChange={(e) => setPendingOffset(Number(e.target.value))}
            />
            <button
              onClick={() => setOffsetHours(pendingOffset)}
              className="px-2 py-1 rounded border text-xs"
              title="Re-parse CSV with this offset"
            >
              Apply
            </button>
          </div>
        </div>
      </div>

      {/* Chart container */}
      <div
        ref={containerRef}
        className="w-full h-[520px] rounded-md border bg-card"
        aria-label="EURUSD candlestick chart"
        role="img"
      />

      {/* Legend */}
      <div className="text-xs text-muted-foreground">
        Green = Close &gt;= Open, Red = Close &lt; Open. Scroll to zoom, drag to pan. Hover to see OHLC at cursor.
      </div>
    </div>
  )
}
