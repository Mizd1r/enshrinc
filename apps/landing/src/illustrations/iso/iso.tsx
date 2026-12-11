/*
 * Tiny isometric toolkit for the line illustrations (same language as the
 * Wyper "how it works" drawings: white blocks, hairline strokes, inset grey
 * slots, one violet accent).
 * World axes: x → right-down, y → left-down, z → up.
 */
import { Children, isValidElement, type CSSProperties, type ReactNode, type SVGProps } from 'react'
import { useInViewOnce } from '@/lib/inview'

const C = Math.cos(Math.PI / 6)
export const P = (x: number, y: number, z = 0): [number, number] => [(x - y) * C, (x + y) * 0.5 - z]
const pts = (a: [number, number][]) => a.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')

export const STROKE = '#b9b9b9'
export const STROKE_SOFT = '#d4d4d4'
export const VIOLET = '#7c42fa'

type BoxProps = {
  x: number; y: number; z?: number; w: number; d: number; h: number
  top?: string; left?: string; right?: string; stroke?: string; sw?: number
  className?: string; opacity?: number; children?: ReactNode
}

/** Axis-aligned block. Children are drawn on the top face. */
export function Box({ x, y, z = 0, w, d, h, top = '#fff', left = '#f6f6f6', right = '#ececec', stroke = STROKE, sw = 1, className, opacity, children }: BoxProps) {
  const t = z + h
  return (
    <g className={className} opacity={opacity} strokeLinejoin="round">
      {/* face toward +y (left on screen) */}
      <polygon points={pts([P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d, t), P(x, y + d, t)])} fill={left} stroke={stroke} strokeWidth={sw} />
      {/* face toward +x (right on screen) */}
      <polygon points={pts([P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d, t), P(x + w, y, t)])} fill={right} stroke={stroke} strokeWidth={sw} />
      <polygon points={pts([P(x, y, t), P(x + w, y, t), P(x + w, y + d, t), P(x, y + d, t)])} fill={top} stroke={stroke} strokeWidth={sw} />
      {children}
    </g>
  )
}

/** Flat rectangle lying on a horizontal plane (an inset slot or a label). */
export function Plate({ x, y, z, w, d, fill = '#efefef', stroke = STROKE, sw = 1, ...rest }: { x: number; y: number; z: number; w: number; d: number; fill?: string; stroke?: string; sw?: number } & Omit<SVGProps<SVGPolygonElement>, 'x' | 'y' | 'z' | 'd' | 'fill' | 'stroke'>) {
  return <polygon points={pts([P(x, y, z), P(x + w, y, z), P(x + w, y + d, z), P(x, y + d, z)])} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" {...rest} />
}

/** Ellipse lying on a horizontal plane (pill / coin top). */
export function Disc({ cx, cy, z, r, fill = VIOLET, stroke = 'none', sw = 1, ...rest }: { cx: number; cy: number; z: number; r: number; fill?: string; stroke?: string; sw?: number } & Omit<SVGProps<SVGEllipseElement>, 'cx' | 'cy' | 'r' | 'z' | 'fill' | 'stroke'>) {
  const [X, Y] = P(cx, cy, z)
  return <ellipse cx={X} cy={Y} rx={r * C * 1.414} ry={r * 0.707} fill={fill} stroke={stroke} strokeWidth={sw} {...rest} />
}

/** Short cylinder (coin). */
export function Coin({ cx, cy, z, r, h = 4, top = '#fff', side = '#efefef', stroke = STROKE, className, children }: { cx: number; cy: number; z: number; r: number; h?: number; top?: string; side?: string; stroke?: string; className?: string; children?: ReactNode }) {
  const [X, Y] = P(cx, cy, z)
  const rx = r * C * 1.414, ry = r * 0.707
  return (
    <g className={className}>
      <path d={`M${X - rx},${Y - h} L${X - rx},${Y} A${rx},${ry} 0 0 0 ${X + rx},${Y} L${X + rx},${Y - h}`} fill={side} stroke={stroke} />
      <ellipse cx={X} cy={Y - h} rx={rx} ry={ry} fill={top} stroke={stroke} />
      {children}
    </g>
  )
}

export function Line3({ a, b, stroke = STROKE_SOFT, sw = 1.2, dash, className }: { a: [number, number, number]; b: [number, number, number]; stroke?: string; sw?: number; dash?: string; className?: string }) {
  const [x1, y1] = P(...a), [x2, y2] = P(...b)
  return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={stroke} strokeWidth={sw} strokeDasharray={dash} className={className} />
}

export function Svg({ vb, className, children }: { vb: string; className?: string; children: ReactNode }) {
  const ref = useInViewOnce<SVGSVGElement>()
  let n = 0
  const kids = Children.map(children, c => {
    if (!isValidElement(c) || c.type === 'defs') return c
    return <g style={{ '--n': n++ } as CSSProperties}>{c}</g>
  })
  return (
    <svg ref={ref} viewBox={vb} className={['iso', className].filter(Boolean).join(' ')} fill="none" aria-hidden xmlns="http://www.w3.org/2000/svg">
      {kids}
    </svg>
  )
}
