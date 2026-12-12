import { memo, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import { chartMs, type SpacingPoint } from "../lib/contraction-stats";
import { fewestForAverage } from "../lib/contractions";
import { clockIn } from "../lib/tracker";
import { Copy, fonts, radii, useColors } from "./ui";

const niceStep = (most: number) => most <= 4 ? 1 : most <= 10 ? 2 : most <= 25 ? 5 : 10;

/**
 * How far apart her contractions have been over the last 2 hours: one line, minutes apart up the side, start to start.
 * A break leaves a gap in the line rather than a spike. One quiet colour and no zones or targets: nothing here reads the
 * line, and VoiceOver hears the same summary in words. Memo'd: its points and summary change by the minute, so the
 * timer's second clock never redraws it.
 */
export const SpacingChart = memo(function SpacingChart({ points, summary, now, timeZone }: { points: readonly SpacingPoint[]; summary: string; now: Date; timeZone?: string | null }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), [width, setWidth] = useState(0),
    drawn = points.filter((point) => !point.afterBreak);
  if (drawn.length < fewestForAverage) return null;
  const text = 11 * Math.min(fontScale || 1, 1.6), height = Math.round(120 * Math.min(fontScale || 1, 1.3)),
    left = text * 2.4, right = 8, top = 8, bottom = text * 2,
    end = now.getTime(), begin = end - chartMs,
    most = Math.max(...drawn.map((point) => point.apart / 60)), step = niceStep(most), ceiling = Math.max(step, Math.ceil(most / step) * step),
    x = (at: number) => left + ((at - begin) / chartMs) * Math.max(width - left - right, 1),
    y = (minutes: number) => top + (1 - minutes / ceiling) * (height - top - bottom),
    ticks = Array.from({ length: ceiling / step + 1 }, (_, index) => index * step);
  // A new line after each break, so no spacing is drawn across one.
  let path = "", lifted = true;
  for (const point of points) {
    if (point.afterBreak) { lifted = true; continue; }
    path += `${lifted ? "M" : "L"}${x(point.at).toFixed(1)} ${y(point.apart / 60).toFixed(1)}`;
    lifted = false;
  }
  return <View style={{ borderRadius: radii.card, backgroundColor: c.surface, paddingHorizontal: 12, paddingVertical: 10, gap: 4 }}>
    <Copy kind="small" tone="muted" limit={1.5}>{drawn.some((point) => point.strong) ? "Minutes apart, last 2 hours · circled: marked strong" : "Minutes apart, last 2 hours"}</Copy>
    <View accessible accessibilityRole="image" accessibilityLabel={summary} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ height }}>
      {width > 0 && <Svg width={width} height={height}>
        {ticks.map((tick) => <Line key={tick} x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke={c.outline} strokeWidth={0.5} />)}
        {ticks.map((tick) => <SvgText key={`t${tick}`} x={left - 6} y={y(tick) + text / 3} fontSize={text} fontFamily={fonts.regular} fill={c.muted} textAnchor="end">{String(tick)}</SvgText>)}
        <SvgText x={left} y={height - text * 0.4} fontSize={text} fontFamily={fonts.regular} fill={c.muted} textAnchor="start">{clockIn(new Date(begin), timeZone)}</SvgText>
        <SvgText x={width - right} y={height - text * 0.4} fontSize={text} fontFamily={fonts.regular} fill={c.muted} textAnchor="end">Now</SvgText>
        <Path d={path} fill="none" stroke={c.accentText} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {/* One she marked strong is a ring around its dot: marked, in the same quiet colour, never a warning. */}
        {drawn.map((point) => <Circle key={point.at} cx={x(point.at)} cy={y(point.apart / 60)} r={3} fill={c.accentText} />)}
        {drawn.filter((point) => point.strong).map((point) => <Circle key={`s${point.at}`} cx={x(point.at)} cy={y(point.apart / 60)} r={6.5} fill="none" stroke={c.accentText} strokeWidth={1.5} />)}
      </Svg>}
    </View>
  </View>;
});
