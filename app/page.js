import TradingChart from "./components/trading-chart"

export const metadata = {
  title: "EURUSD Chart",
  description: "Interactive EURUSD candlestick chart with timeframes and drawing tools",
}


export default function Page() {
  return (
    <main className="p-4 md:p-6">
      <div className="max-w-6xl mx-auto">
        <h1 className="text-xl md:text-2xl font-semibold mb-4">EURUSD — Interactive Chart</h1>
        <TradingChart />
      </div>
    </main>
  )
}
