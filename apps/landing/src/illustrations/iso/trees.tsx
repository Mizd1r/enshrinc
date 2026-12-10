import { Box, Plate, Disc, Line3, Svg, VIOLET } from './iso'

const vTop = '#fff', vLeft = '#f7f3ff', vRight = '#ece4ff', vStroke = '#a98af5'

/* Stateful path: XMSS-style Merkle tree. Burned leaves are filled, the next leaf glows. */
export function MerkleIllustration({ className }: { className?: string }) {
  const S = 34 // leaf pitch
  const leaves = Array.from({ length: 8 }, (_, i) => i)
  const levels = [
    { n: 8, z: 12, size: 22 },
    { n: 4, z: 75, size: 26 },
    { n: 2, z: 138, size: 30 },
    { n: 1, z: 201, size: 34 },
  ]
  const cx = (lvl: number, i: number) => {
    const span = 8 / levels[lvl].n
    return (i * span + span / 2) * S
  }
  const y0 = 40
  return (
    <Svg vb="-80 -150 335 335" className={className}>
      <Box x={-10} y={10} w={8 * S + 20} d={60} h={12} />
      {/* links */}
      {levels.slice(1).map((lv, l) =>
        Array.from({ length: lv.n }).map((_, i) => {
          const p = cx(l + 1, i)
          return [0, 1].map(k => {
            const c = cx(l, i * 2 + k)
            return <Line3 key={`${l}-${i}-${k}`} a={[c, y0, levels[l].z + 10]} b={[p, y0, lv.z]} stroke={l + 1 === 3 ? '#c6b2ff' : '#cfcfcf'} />
          })
        }),
      )}
      {/* nodes, back to front by level */}
      {levels.map((lv, l) =>
        Array.from({ length: lv.n }).map((_, i) => {
          const c = cx(l, i), s = lv.size
          const root = l === 3
          const burned = l === 0 && i < 3
          const next = l === 0 && i === 3
          return (
            <Box key={`${l}-${i}`} x={c - s / 2} y={y0 - s / 2} z={l === 0 ? 12 : lv.z} w={s} d={s} h={l === 0 ? 8 : 10}
              top={root || next ? vTop : burned ? '#e4e4e4' : '#fff'} left={root || next ? vLeft : burned ? '#d9d9d9' : '#f6f6f6'} right={root || next ? vRight : burned ? '#cfcfcf' : '#ececec'}
              stroke={root || next ? vStroke : undefined} className={next ? 'iso-blink' : undefined}>
              {root && <Disc cx={c} cy={y0} z={lv.z + 10} r={9} fill={VIOLET} />}
              {next && <Disc cx={c} cy={y0} z={20} r={5} fill={VIOLET} />}
            </Box>
          )
        }),
      )}
      {leaves.length > 0 && <Plate x={-4} y={70} z={12} w={8 * S + 8} d={0.1} fill="none" stroke="none" />}
    </Svg>
  )
}

/* Stateless path: a hypertree, five XMSS layers stacked, FORS at the bottom. */
export function HypertreeIllustration({ className }: { className?: string }) {
  return (
    <Svg vb="-125 -138 250 272" className={className}>
      {/* FORS base */}
      <Box x={0} y={0} w={130} d={130} h={10} top="#fafafa">
        {Array.from({ length: 10 }).map((_, i) => (
          <Plate key={i} x={10 + i * 11.5} y={100} z={10} w={7} d={20} fill="#eeeeee" stroke="#cfcfcf" sw={0.8} />
        ))}
      </Box>
      {[0, 1, 2, 3, 4].map(l => {
        const top = l === 4
        return (
          <g key={l} className="iso-layer" style={{ animationDelay: `${l * 0.18}s` }}>
            <Box x={10} y={10} z={26 + l * 24} w={110} d={110} h={8}
              top={top ? vTop : '#fff'} left={top ? vLeft : '#f6f6f6'} right={top ? vRight : '#ececec'} stroke={top ? vStroke : undefined}>
              {top ? (
                <Disc cx={65} cy={65} z={26 + l * 24 + 8} r={14} fill={VIOLET} />
              ) : (
                <Plate x={25} y={25} z={26 + l * 24 + 8} w={80} d={80} fill="none" stroke="#dedede" sw={0.8} strokeDasharray="3 4" />
              )}
            </Box>
          </g>
        )
      })}
    </Svg>
  )
}

/* Why quantum-safe: an ed25519 account (open, key visible) next to an Enshrinc vault (sealed). */
export function ExposedIllustration({ className }: { className?: string }) {
  return (
    <Svg vb="-130 -85 390 268" className={className}>
      {/* open ed25519 box */}
      <Box x={0} y={60} w={80} d={80} h={40} top="#fafafa" />
      <g transform="translate(0,-18)">
        <Box x={0} y={60} z={52} w={80} d={80} h={6} top="#fff" opacity={0.95} />
      </g>
      <Disc cx={40} cy={100} z={40} r={14} fill="#e6e6e6" stroke="#bdbdbd" />
      {/* exposed public key ray */}
      <Line3 a={[40, 100, 46]} b={[40, 100, 140]} dash="2 4" stroke="#bdbdbd" />
      {/* sealed vault */}
      <Box x={170} y={-20} w={100} d={100} h={64} top="#fff" left={vLeft} right={vRight} stroke={vStroke}>
        <Plate x={190} y={0} z={64} w={60} d={60} fill="#f3edff" stroke="#c6b2ff" />
        <Disc cx={220} cy={30} z={64} r={14} fill={VIOLET} />
      </Box>
    </Svg>
  )
}
