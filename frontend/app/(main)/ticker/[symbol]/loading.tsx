export default function TickerLoading() {
  return (
    <main className="relative mx-auto min-h-[70vh] max-w-7xl space-y-4 p-4 md:p-6">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-2 top-2 z-[1] min-h-[60%] rounded-2xl border border-[#2a2e3d]/40 bg-[#0f1118]/30 backdrop-blur-md md:inset-x-4"
      />

      <section className="card relative overflow-hidden backdrop-blur-sm">
        <div className="absolute inset-0 bg-gradient-to-br from-[#1a1d28]/60 to-transparent" aria-hidden />
        <div className="relative space-y-3">
          <div className="h-4 w-40 animate-pulse rounded bg-[#242836]" />
          <div className="h-8 w-3/4 max-w-md animate-pulse rounded bg-[#242836]" />
          <div className="h-6 w-48 animate-pulse rounded bg-[#242836]" />
          <div className="h-4 w-72 max-w-full animate-pulse rounded bg-[#242836]" />
        </div>
      </section>

      <div className="relative flex gap-2 rounded-lg border border-[#2a2e3d]/80 bg-[#1a1d28]/50 p-1 backdrop-blur-sm">
        <div className="h-9 w-24 animate-pulse rounded-md bg-[#242836]/90" />
        <div className="h-9 w-28 animate-pulse rounded-md bg-[#242836]/90" />
      </div>

      <section className="card relative overflow-hidden backdrop-blur-sm">
        <div className="absolute inset-0 bg-[#131722]/40 backdrop-blur-[2px]" aria-hidden />
        <div className="relative space-y-3">
          <div className="flex justify-between gap-2">
            <div className="h-5 w-28 animate-pulse rounded bg-[#242836]" />
            <div className="h-7 w-28 animate-pulse rounded-md bg-[#242836]" />
          </div>
          <div className="h-3 w-16 animate-pulse rounded bg-[#242836]" />
          <div className="h-[280px] w-full animate-pulse rounded-md bg-[#131722] opacity-90 md:h-[320px]" />
          <div className="flex gap-1 pt-1">
            {["1D", "5D", "1M", "3M"].map((k) => (
              <div key={k} className="h-8 w-10 animate-pulse rounded bg-[#242836]" />
            ))}
          </div>
        </div>
      </section>

      <section className="card relative backdrop-blur-sm">
        <div className="mb-3 h-5 w-48 animate-pulse rounded bg-[#242836]" />
        <div className="h-[200px] w-full animate-pulse rounded-md bg-[#131722] opacity-90" />
      </section>

      <section className="card relative backdrop-blur-sm">
        <div className="mb-3 h-5 w-36 animate-pulse rounded bg-[#242836]" />
        <div className="h-[180px] w-full animate-pulse rounded-md bg-[#131722] opacity-90" />
      </section>
    </main>
  );
}
