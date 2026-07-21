export default function MainLoading() {
  return (
    <div className="relative mx-auto min-h-[50vh] max-w-7xl space-y-4 p-4 md:p-6">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-4 top-4 z-10 h-40 rounded-xl border border-[#2a2e3d]/60 bg-[#1a1d28]/50 backdrop-blur-md md:inset-x-6"
      />

      <header className="card relative overflow-hidden backdrop-blur-sm">
        <div className="absolute inset-0 bg-gradient-to-br from-[#1a1d28]/80 to-transparent backdrop-blur-[2px]" aria-hidden />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 shrink-0 animate-pulse rounded bg-[#242836]" />
            <div className="space-y-2">
              <div className="h-6 w-28 animate-pulse rounded bg-[#242836]" />
              <div className="h-4 w-64 max-w-full animate-pulse rounded bg-[#242836]" />
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:items-end">
            <div className="h-8 w-40 animate-pulse rounded-full bg-[#242836]" />
            <div className="h-4 w-48 animate-pulse rounded bg-[#242836]" />
          </div>
        </div>
      </header>

      <section className="card relative overflow-hidden backdrop-blur-sm">
        <div className="absolute inset-0 bg-[#131722]/50 backdrop-blur-[1px]" aria-hidden />
        <div className="relative space-y-4 pt-2">
          <div className="h-12 w-full max-w-md animate-pulse rounded bg-[#242836]" />
          <div className="h-6 w-full max-w-sm animate-pulse rounded bg-[#242836]" />
          <div className="h-[320px] w-full animate-pulse rounded-lg bg-[#131722]/90 md:h-[380px]" />
          <div className="flex flex-wrap gap-1 pt-2">
            {["1D", "5D", "1M", "3M", "6M", "1Y", "ALL"].map((w) => (
              <div key={w} className="h-8 w-10 animate-pulse rounded bg-[#242836]" />
            ))}
          </div>
        </div>
      </section>

      <section className="card relative backdrop-blur-sm">
        <div className="mb-3 h-4 w-48 animate-pulse rounded bg-[#242836]" />
        <div className="grid gap-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-md bg-[#131722]" />
          ))}
        </div>
      </section>
    </div>
  );
}
