import { Fragment, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import { cdcPercentileLines, curve, lastCdcMonth, lastMonth, plottedIn, type ChartMeasure, type ChartSex, type ChartUnit, type GrowthPoint, type GrowthReference } from "@/lib/growth-chart";
import { fonts, useColors } from "./ui";

/** The lines drawn. CDC prints nine, which run together at this size; every one still counts in the words beside the chart. */
const whoLines = [2, 10, 25, 50, 75, 90, 98] as const;
const axisUnits: Record<ChartUnit, string> = { lb: "pounds", kg: "kilograms", in: "inches", cm: "centimeters", "kg/m²": "kg/m²" };
/** Enough room for a newborn's first dots to spread out; it widens as she grows. */
const spans = [6, 12, lastMonth];
const niceStep = (range: number) => {
  const raw = range / 4, power = 10 ** Math.floor(Math.log10(raw)), scaled = raw / power;
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power;
};

/** CDC's percentile lines with her dots on them. One quiet colour for every line and no zones: nothing here reads a dot. */
export function GrowthChart({ sex, measure, unit, points, label, reference }: { sex: ChartSex; measure: ChartMeasure; unit: ChartUnit; points: readonly GrowthPoint[]; label: string; reference: GrowthReference }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), [width, setWidth] = useState(0),
    text = 11 * Math.min(fontScale, 1.6), height = Math.round(280 * Math.min(fontScale, 1.3)),
    left = text * 3, right = text * 2.2, top = 10, bottom = text * 3,
    plotted = points.filter((point) => point.onChart),
    older = reference === "cdc", start = older ? lastMonth : 0,
    end = older ? lastCdcMonth : spans.find((months) => plotted.every((point) => point.months <= months)) ?? lastMonth,
    lines = (older ? cdcPercentileLines : whoLines).map((line) => ({ line, values: curve(sex, measure, line, unit, reference).filter((one) => one.months <= end) })),
    // A dot beyond the lines widens the chart rather than falling off it.
    dots = plotted.map((point) => plottedIn(point, unit)),
    low = Math.min(...lines[0].values.map((one) => one.value), ...dots), high = Math.max(...lines[lines.length - 1].values.map((one) => one.value), ...dots),
    step = niceStep(high - low), floor = Math.floor(low / step) * step, ceiling = Math.ceil(high / step) * step,
    x = (months: number) => left + ((months - start) / (end - start)) * Math.max(width - left - right, 1),
    y = (value: number) => top + (1 - (value - floor) / (ceiling - floor)) * (height - top - bottom),
    ticks = Array.from({ length: Math.round((ceiling - floor) / step) + 1 }, (_, index) => floor + index * step),
    ageStep = older ? 36 : end === 6 ? 1 : end === 12 ? 3 : 6,
    months = Array.from({ length: (end - start) / ageStep + 1 }, (_, index) => start + index * ageStep),
    path = (values: { months: number; value: number }[]) => values.map((one, index) => `${index ? "L" : "M"}${x(one.months).toFixed(1)} ${y(one.value).toFixed(1)}`).join(" "),
    labelSize = text * 0.9, labelGap = labelSize + 2,
    labelEnds = lines.map(({ values }) => y(values[values.length - 1].value)),
    labelY: number[] = [];
  for (const [index, endY] of labelEnds.entries()) {
    // Place labels bottom to top, keeping enough room at the top for the remaining labels.
    const highest = top + labelSize + (labelEnds.length - 1 - index) * labelGap;
    const lowest = index === 0 ? Infinity : labelY[index - 1] - labelGap;
    labelY.push(Math.max(highest, Math.min(lowest, endY + labelSize / 3)));
  }
  return <View accessible accessibilityRole="image" accessibilityLabel={label} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ height }}>
    {width > 0 && <Svg width={width} height={height}>
      {ticks.map((tick) => <Line key={tick} x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke={c.outline} strokeWidth={0.5} />)}
      {ticks.map((tick) => <SvgText key={`t${tick}`} x={left - 6} y={y(tick) + text / 3} fontSize={text} fontFamily={fonts.regular} fill={c.muted} textAnchor="end">{String(Math.round(tick * 10) / 10)}</SvgText>)}
      {months.map((month) => <SvgText key={month} x={x(month)} y={height - bottom + text * 1.4} fontSize={text} fontFamily={fonts.regular} fill={c.muted} textAnchor="middle">{String(older ? month / 12 : month)}</SvgText>)}
      <SvgText x={left + (width - left - right) / 2} y={height - text * 0.3} fontSize={text} fontFamily={fonts.regular} fill={c.muted} textAnchor="middle">{`Age in ${older ? "years" : "months"} · ${axisUnits[unit]}`}</SvgText>
      {lines.map(({ line, values }) => <Path key={line} d={path(values)} fill="none" stroke={c.muted} strokeWidth={line === 50 ? 1.5 : 0.75} opacity={line === 50 ? 0.9 : 0.6} />)}
      {lines.map(({ line }, index) => <Fragment key={`l${line}`}>
        <Line x1={width - right} x2={width - right + 5} y1={labelEnds[index]} y2={labelY[index] - labelSize / 3} stroke={c.muted} strokeWidth={0.5} />
        <SvgText x={width - right + 7} y={labelY[index]} fontSize={labelSize} fontFamily={fonts.regular} fill={c.muted}>{String(line)}</SvgText>
      </Fragment>)}
      {plotted.length > 1 && <Path d={path(plotted.map((point) => ({ months: point.months, value: plottedIn(point, unit) })))} fill="none" stroke={c.accent} strokeWidth={2} />}
      {/* Below the dot, where the next measurement isn't, on a ground of its own so the lines don't run through it. */}
      {plotted.filter((point) => point.atBirth).map((point) => [c.groupedBackground, c.text].map((ink, layer) => <SvgText key={`birth${layer}`} x={x(point.months) + 8} y={y(plottedIn(point, unit)) + text + 6} fontSize={text} fontFamily={fonts.semibold}
        fill={ink} {...(layer ? {} : { stroke: ink, strokeWidth: 4 })}>Birth</SvgText>))}
      {plotted.map((point) => <Circle key={point.record?.id ?? "birth"} cx={x(point.months)} cy={y(plottedIn(point, unit))} r={4.5} fill={point.atBirth ? c.surface : c.accent} stroke={point.atBirth ? c.accent : c.surface} strokeWidth={point.atBirth ? 2 : 1.5} />)}
    </Svg>}
  </View>;
}
