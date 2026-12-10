import { Box, Plate, Disc, Coin, Line3, Svg, P, VIOLET, STROKE } from './iso'

/* Step 1 — 24 words become a key, in the browser. */
export function SeedIllustration({ className }: { className?: string }) {
  const tiles = []
  for (let r = 0; r < 6; r++)
    for (let c = 0; c < 4; c++) {
      const hot = r === 2 && c === 1
      tiles.push(<Plate key={`${r}-${c}`} x={14 + c * 44} y={14 + r * 17} z={10} w={36} d={11} fill={hot ? '#e9dfff' : '#f1f1f1'} stroke={hot ? VIOLET : '#c9c9c9'} sw={hot ? 1.2 : 0.9} className={hot ? 'iso-blink' : undefined} />)
    }
  return (
    <Svg vb="-182 -72 356 236" className={className}>
      {/* browser block, back-left */}
      <Line3 a={[-40, 60, 8]} b={[10, 60, 8]} dash="3 4" />
      <Box x={-110} y={40} w={70} d={50} h={18}>
        <Plate x={-100} y={50} z={18} w={50} d={8} fill="#f1f1f1" />
        <Plate x={-100} y={64} z={18} w={30} d={8} fill="#f1f1f1" />
      </Box>
      {/* the 24-word slab */}
      <Box x={0} y={0} w={190} d={118} h={10}>{tiles}</Box>
      {/* key chip floating above */}
      <g className="iso-float">
        <Line3 a={[78, 58, 10]} b={[78, 58, 58]} dash="2 4" stroke="#c6b2ff" />
        <Box x={56} y={36} z={58} w={46} d={46} h={12} top="#fff" right="#f0eafe" left="#f7f3ff" stroke="#a98af5">
          <Disc cx={79} cy={59} z={70} r={13} fill={VIOLET} />
          <Disc cx={79} cy={59} z={70} r={5} fill="#fff" />
        </Box>
      </g>
    </Svg>
  )
}

/* Step 2 — deposit: coins drop into the vault block. */
export function VaultIllustration({ className }: { className?: string }) {
  return (
    <Svg vb="-180 -105 360 285" className={className}>
      {/* ground plate */}
      <Plate x={-30} y={-30} z={0} w={200} d={200} fill="none" stroke="#e2e2e2" sw={1} strokeDasharray="3 5" />
      <Box x={20} y={20} w={110} d={110} h={70}>
        {/* slot */}
        <Plate x={45} y={68} z={70} w={60} d={14} fill="#e9e9e9" />
        <Plate x={50} y={72} z={70} w={50} d={6} fill="#dcdcdc" stroke="#c4c4c4" sw={0.8} />
      </Box>
      {/* lock plate on the right face */}
      <polygon points={[P(130, 55, 22), P(130, 95, 22), P(130, 95, 48), P(130, 55, 48)].map(p => p.join(',')).join(' ')} fill="#f7f7f7" stroke={STROKE} />
      <Disc cx={130} cy={75} z={35} r={0} />
      {/* falling coins */}
      <g className="iso-drop" style={{ animationDelay: '0s' }}>
        <Coin cx={75} cy={75} z={118} r={20} h={5} top="#f3edff" side="#e6dbff" stroke="#a98af5">
          <Disc cx={75} cy={75} z={123} r={9} fill={VIOLET} />
        </Coin>
      </g>
      <g className="iso-drop" style={{ animationDelay: '1.4s' }}>
        <Coin cx={75} cy={75} z={118} r={20} h={5} />
      </g>
      <g className="iso-float">
        <Coin cx={-40} cy={110} z={14} r={18} h={5} />
        <Coin cx={-40} cy={110} z={24} r={18} h={5} />
        <Coin cx={-40} cy={110} z={34} r={18} h={5} top="#f3edff" side="#e6dbff" stroke="#a98af5" />
      </g>
    </Svg>
  )
}

/* Step 3 — the program verifies the signature: a scan beam passes a long slab (Wyper step 2 language). */
export function VerifyIllustration({ className }: { className?: string }) {
  return (
    <Svg vb="-130 -90 330 285" className={className}>
      <defs>
        <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={VIOLET} stopOpacity=".55" />
          <stop offset="1" stopColor={VIOLET} stopOpacity="0" />
        </linearGradient>
      </defs>
      <Box x={0} y={0} w={220} d={64} h={16}>
        {Array.from({ length: 8 }).map((_, i) => (
          <Plate key={i} x={14 + i * 25} y={16} z={16} w={18} d={32} fill={i < 5 ? '#ede6ff' : '#f1f1f1'} stroke={i < 5 ? '#b49cf7' : '#cfcfcf'} sw={0.9} />
        ))}
      </Box>
      {/* scanner bar sweeping along x */}
      <g className="iso-scan">
        <polygon points={[P(0, -8, 22), P(0, 72, 22), P(0, 72, -40), P(0, -8, -40)].map(p => p.join(',')).join(' ')} fill="url(#beam)" />
        <Box x={-3} y={-10} z={16} w={6} d={84} h={6} top="#8a8a8a" left="#777" right="#999" stroke="#6b6b6b" />
      </g>
      {/* signed chunk entering */}
      <g className="iso-float">
        <Box x={-90} y={10} z={30} w={46} d={40} h={8} top="#fff" right="#f0eafe" left="#f7f3ff" stroke="#a98af5">
          <Plate x={-82} y={18} z={38} w={30} d={6} fill="#e3d7ff" stroke="#b49cf7" sw={0.8} />
          <Plate x={-82} y={30} z={38} w={20} d={6} fill="#e3d7ff" stroke="#b49cf7" sw={0.8} />
        </Box>
      </g>
      <Line3 a={[-44, 30, 30]} b={[0, 30, 16]} dash="2 4" stroke="#c6b2ff" />
    </Svg>
  )
}
