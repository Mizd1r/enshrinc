import { cn } from '@/lib/utils'
import { Mark } from './brand'

/*
 * DASHBOARD SLOT — placeholder for real product screenshots.
 * When the dashboard is ready, replace the <Skeleton/> with:
 *   <img src="/shots/dashboard.png" alt="Enshrinc dashboard" className="block w-full" />
 * The outer frame (Wyper "device" bezel) stays as is.
 */

const bar = 'rounded-[3px] bg-[#efefef]'

function Skeleton({ variant }: { variant: 'wallet' | 'keys' | 'terminal' }) {
  return (
    <div className="flex aspect-[16/10] w-full text-[0px]">
      {/* rail */}
      <div className="hidden w-[52px] shrink-0 flex-col items-center gap-3 border-r border-[#efefef] py-4 sm:flex">
        <Mark className="size-5 text-brand" />
        <div className="mt-3 size-6 rounded-md bg-[#f3edff]" />
        <div className="size-6 rounded-md bg-[#f4f4f4]" />
        <div className="size-6 rounded-md bg-[#f4f4f4]" />
      </div>
      {/* sidebar */}
      <div className="hidden w-[22%] shrink-0 flex-col gap-2.5 border-r border-[#efefef] p-4 md:flex">
        <div className={cn(bar, 'h-7 w-full bg-[#f6f6f6]')} />
        <div className={cn(bar, 'mt-3 h-2 w-1/3')} />
        {Array.from({ length: 7 }).map((_, i) => (
          <div key={i} className={cn('flex items-center gap-2 rounded-md px-2 py-1.5', i === (variant === 'wallet' ? 0 : variant === 'keys' ? 2 : 4) && 'bg-[#f6f6f6]')}>
            <div className="size-3 rounded-[3px] bg-[#e9e9e9]" />
            <div className={cn(bar, 'h-2')} style={{ width: `${40 + ((i * 17) % 35)}%` }} />
          </div>
        ))}
      </div>
      {/* main */}
      <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {[56, 44, 64, 40].map((w, i) => <div key={i} className={cn(bar, 'h-6', i === 0 && 'bg-[#f3edff]')} style={{ width: w }} />)}
          </div>
          <div className="flex gap-2"><div className="size-6 rounded-full bg-[#f1f1f1]" /><div className="size-6 rounded-full bg-[#f1f1f1]" /></div>
        </div>
        <div className="grid flex-1 grid-cols-3 gap-3">
          <div className="col-span-3 flex flex-col rounded-lg border border-[#efefef] p-4 lg:col-span-2">
            <div className={cn(bar, 'h-2 w-20')} />
            <div className={cn(bar, 'mt-2 h-5 w-36 bg-[#e8e8e8]')} />
            <svg viewBox="0 0 400 120" preserveAspectRatio="none" className="mt-auto h-[46%] w-full">
              <defs>
                <linearGradient id={`a-${variant}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#7c42fa" stopOpacity=".18" />
                  <stop offset="1" stopColor="#7c42fa" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d="M0,92 C40,88 60,70 100,74 C140,78 160,52 200,56 C240,60 260,30 300,36 C340,42 360,18 400,14 L400,120 L0,120 Z" fill={`url(#a-${variant})`} />
              <path d="M0,92 C40,88 60,70 100,74 C140,78 160,52 200,56 C240,60 260,30 300,36 C340,42 360,18 400,14" fill="none" stroke="#7c42fa" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
          <div className="hidden flex-col gap-2 rounded-lg border border-[#efefef] p-4 lg:flex">
            <div className={cn(bar, 'h-2 w-16')} />
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-2 py-1">
                <div className={cn('size-5 rounded-full', i === 1 ? 'bg-[#e9dfff]' : 'bg-[#f1f1f1]')} />
                <div className={cn(bar, 'h-2 flex-1')} />
                <div className={cn(bar, 'h-2 w-8')} />
              </div>
            ))}
          </div>
          <div className="col-span-3 flex flex-col gap-2 rounded-lg border border-[#efefef] p-4">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3">
                <div className="size-4 rounded-[4px] bg-[#f1f1f1]" />
                <div className={cn(bar, 'h-2 w-1/4')} />
                <div className={cn(bar, 'h-2 w-1/6')} />
                <div className={cn(bar, 'ml-auto h-2 w-12', i === 0 && 'bg-[#e9dfff]')} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Real app screen (from apps/dashboard) inside the Wyper bezel; skeleton only as fallback. */
export function Shot({ name, alt, eager }: { name: string; alt: string; eager?: boolean }) {
  return (
    <img
      src={`/shots/${name}.webp`}
      srcSet={`/shots/${name}.webp 1440w, /shots/${name}@2x.webp 2880w`}
      sizes="(min-width: 1024px) 960px, 100vw"
      width={1440}
      height={900}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      {...(eager ? { fetchPriority: 'high' as const } : {})}
      className="block aspect-[16/10] h-auto w-full"
    />
  )
}

export function DashboardSlot({ variant = 'wallet', className, dark = false, shot, alt = 'Enshrinc app', eager }: { variant?: 'wallet' | 'keys' | 'terminal'; className?: string; dark?: boolean; shot?: string; alt?: string; eager?: boolean }) {
  return (
    <div
      data-slot="dashboard"
      className={cn(
        'rounded-[22px] p-2.5 md:p-3',
        dark ? 'bg-[#3a3a3a] shadow-[0_0_0_1px_#4a4a4a]' : 'bg-[#f4f4f4] shadow-[0_0_0_1px_#ececec]',
        className,
      )}
    >
      <div className="overflow-hidden rounded-[14px] border border-[#e6e6e6] bg-white">
        {shot ? <Shot name={shot} alt={alt} eager={eager} /> : <Skeleton variant={variant} />}
      </div>
    </div>
  )
}
