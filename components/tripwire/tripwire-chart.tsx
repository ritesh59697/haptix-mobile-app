/**
 * CoinGecko price line with the tripwire drawn across it. The wire is the point of
 * the chart: you see how far the price is from your line, not just where it went.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { Linking, Text, TouchableOpacity, View } from 'react-native'
import Svg, { Line, Path, Circle, Text as SvgText } from 'react-native-svg'
import { useAppTheme } from '@/components/theme/theme-context'
import { typeScale } from '@/theme/tokens'
import { getMeta, type Attribution } from '@/utils/tripwire/tripwire-api'

type Props = {
  points: number[]
  width: number
  height: number
  /** Price level of the wire, if the tripwire is price-based. */
  wire?: number | null
  wireLabel?: string
  tripped?: boolean
}

export function TripwireChart({ points, width, height, wire, wireLabel, tripped }: Props) {
  const { theme } = useAppTheme()
  const geom = useMemo(() => {
    if (points.length < 2) return null
    const lo = Math.min(...points, wire ?? Infinity)
    const hi = Math.max(...points, wire ?? -Infinity)
    const pad = (hi - lo) * 0.12 || hi * 0.01 || 1
    const min = lo - pad
    const max = hi + pad
    const y = (v: number) => height - ((v - min) / (max - min)) * height
    const x = (i: number) => (i / (points.length - 1)) * width
    const d = points.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
    return { d, y, lastX: x(points.length - 1), lastY: y(points[points.length - 1]) }
  }, [points, width, height, wire])

  if (!geom) {
    return <View style={{ width, height, borderRadius: 12, backgroundColor: theme.bgElevated }} />
  }
  const up = points[points.length - 1] >= points[0]
  const lineColor = up ? theme.emerald : theme.rose
  const wireColor = tripped ? theme.rose : theme.amber
  const wy = wire != null ? geom.y(wire) : null

  return (
    <Svg width={width} height={height}>
      {wy != null && (
        <>
          <Line x1={0} x2={width} y1={wy} y2={wy} stroke={wireColor} strokeWidth={1.5} strokeDasharray="6 5" />
          {wireLabel ? (
            <SvgText x={4} y={wy - 6} fill={wireColor} fontSize={typeScale.micro} fontFamily="SpaceMono">
              {wireLabel}
            </SvgText>
          ) : null}
        </>
      )}
      <Path d={geom.d} stroke={lineColor} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
      <Circle cx={geom.lastX} cy={geom.lastY} r={3.5} fill={lineColor} />
    </Svg>
  )
}

/** CoinGecko attribution, required wherever CoinGecko data is shown. */
export function CoinGeckoAttribution({
  attribution,
  align = 'left',
}: {
  attribution: Attribution | null
  align?: 'left' | 'center'
}) {
  const { theme } = useAppTheme()
  if (!attribution) return null
  return (
    <TouchableOpacity
      accessibilityRole="link"
      onPress={() => Linking.openURL(attribution.url)}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ alignSelf: align === 'center' ? 'center' : 'flex-start' }}
    >
      <Text style={{ color: theme.textMuted, fontSize: typeScale.caption, fontFamily: 'SpaceMono' }}>
        {attribution.text} <Text style={{ color: theme.accent, textDecorationLine: 'underline' }}>coingecko.com</Text>
      </Text>
    </TouchableOpacity>
  )
}

/** Attribution text and link as the relay serves them (null until loaded or offline). */
export function useCoinGeckoAttribution() {
  const [a, setA] = useState<Attribution | null>(null)
  useEffect(() => {
    getMeta()
      .then((m) => setA(m.attribution))
      .catch(() => setA(null))
  }, [])
  return a
}
