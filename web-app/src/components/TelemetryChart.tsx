import { useMemo, useRef, useEffect } from 'react';
import ReactECharts from 'echarts-for-react';
import type { TrackPoint } from '../utils/telemetryParser';
import type { Lap } from '../utils/lapTimer';
import { getLapColor, hexToRgba } from '../utils/lapColors';
import { createPitTimeTransform } from '../utils/pitTimeFilter';

interface TelemetryChartProps {
  points: TrackPoint[];
  currentTime: Date | null;
  onTimeScrub: (time: Date) => void;
  onZoomChange?: (startIdx: number, endIdx: number) => void;
  laps?: Lap[];
  lapsByColor?: boolean;
  selectedLapNumber?: number | null;
  removePitTime?: boolean;
  minMovingSpeedKmH?: number;
}

export default function TelemetryChart({ 
  points, 
  currentTime, 
  onTimeScrub, 
  onZoomChange,
  laps = [],
  lapsByColor = false,
  selectedLapNumber = null,
  removePitTime = true,
  minMovingSpeedKmH = 10
}: TelemetryChartProps) {
  const chartRef = useRef<ReactECharts>(null);
  const lastScrubbedMsRef = useRef<number | null>(null);
  
  // Clean points once
  const cleanPoints = useMemo(() => {
    if (points.length === 0) return [];
    const valid = points.filter(p => p.time instanceof Date && !isNaN(p.time.getTime()) && !isNaN(p.speedKmH));
    if (valid.length === 0) return [];

    const baseYear = valid[Math.floor(valid.length / 2)].time.getUTCFullYear();
    const clean = valid.filter(p => Math.abs(p.time.getUTCFullYear() - baseYear) <= 1);
    clean.sort((a, b) => a.time.getTime() - b.time.getTime());
    return clean;
  }, [points]);

  // Create pit time compression transform
  const pitTransform = useMemo(() => {
    if (!removePitTime || selectedLapNumber !== null || cleanPoints.length < 2) {
      return {
        intervals: [],
        totalExcisedMs: 0,
        toChartTime: (t: number) => t,
        toRealTime: (t: number) => t,
        filterCleanPoints: (pts: TrackPoint[]) => pts,
      };
    }
    return createPitTimeTransform(cleanPoints, minMovingSpeedKmH);
  }, [cleanPoints, removePitTime, selectedLapNumber, minMovingSpeedKmH]);

  const options = useMemo(() => {
    if (cleanPoints.length === 0) return {};

    const markLineConfig = {
      symbol: ['none', 'none'],
      label: { show: false },
      lineStyle: { color: '#ffffff', width: 1, type: 'solid' },
      data: [] as { xAxis: number }[],
      animation: false // prevent lag when scrubbing
    };

    let series: any[] = [];

    if (lapsByColor && selectedLapNumber === null && laps && laps.length > 0) {
      // MULTI-LAP COLORIZATION: Each lap has its distinct matching color
      laps.forEach((lap, idx) => {
        const color = getLapColor(lap.lapNumber, lap.lapType);
        const lapName = lap.label || (lap.lapType === 'pre-lap' ? 'Pre-Lap' : lap.lapType === 'post-lap' ? 'Post-Lap' : `Lap ${lap.lapNumber}`);
        const lapPoints = lap.points.filter(p => p.time instanceof Date && !isNaN(p.time.getTime()) && !isNaN(p.speedKmH));
        const lapData = lapPoints.map(p => [pitTransform.toChartTime(p.time.getTime()), Math.round(p.speedKmH * 10) / 10]);

        series.push({
          name: lapName,
          type: 'line',
          smooth: true,
          symbol: 'none',
          sampling: 'lttb',
          itemStyle: { color },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: hexToRgba(color, 0.4) },
                { offset: 1, color: hexToRgba(color, 0.03) }
              ]
            }
          },
          data: lapData,
          markLine: idx === 0 ? markLineConfig : undefined
        });
      });
    } else {
      // Single lap or standard single-color
      const selectedLapObj = selectedLapNumber !== null ? laps.find(l => l.lapNumber === selectedLapNumber) : null;
      const lineColor = (lapsByColor && selectedLapNumber !== null) 
        ? getLapColor(selectedLapNumber, selectedLapObj?.lapType) 
        : '#ef4444';
      const lapName = selectedLapObj?.label 
        || (selectedLapObj?.lapType === 'pre-lap' ? 'Pre-Lap' : selectedLapObj?.lapType === 'post-lap' ? 'Post-Lap' : (selectedLapNumber !== null ? `Lap ${selectedLapNumber}` : 'Speed'));
      const filtered = pitTransform.filterCleanPoints(cleanPoints);
      const data = filtered.map(p => [
        pitTransform.toChartTime(p.time.getTime()),
        Math.round(p.speedKmH * 10) / 10
      ]);

      series = [
        {
          name: lapName,
          type: 'line',
          smooth: true,
          symbol: 'none',
          sampling: 'lttb',
          itemStyle: { color: lineColor },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: hexToRgba(lineColor, 0.45) },
                { offset: 1, color: hexToRgba(lineColor, 0.04) }
              ]
            }
          },
          data,
          markLine: markLineConfig
        }
      ];
    }

    return {
      tooltip: {
        trigger: 'axis',
        confine: true,
        axisPointer: { 
          type: 'cross',
          handle: { show: true, size: 40, margin: 40 }
        },
        formatter: (params: any) => {
          if (!params || params.length === 0) return '';
          const item = params.find((p: any) => p && p.value && p.value[1] !== undefined) || params[0];
          if (item && item.value) {
            const chartTimeMs = item.value[0];
            const speed = item.value[1];
            const realTimeMs = pitTransform.toRealTime(chartTimeMs);
            const date = new Date(realTimeMs);
            const seriesName = item.seriesName || 'Speed';
            const marker = item.marker || '';
            const pad = (n: number) => n.toString().padStart(2, '0');
            const timeStr = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
            return `${timeStr}<br/>${marker} <b>${seriesName}</b>: ${speed} km/h`;
          }
          return '';
        }
      },
      grid: {
        left: '5%',
        right: '2%',
        bottom: '25%',
        top: '5%'
      },
      xAxis: {
        type: 'time',
        boundaryGap: false,
        min: 'dataMin',
        max: 'dataMax',
        axisLine: { lineStyle: { color: '#525252' } }, // neutral-600
        splitLine: { show: false },
        axisLabel: { show: false } 
      },
      yAxis: {
        type: 'value',
        name: 'km/h',
        nameTextStyle: { color: '#a3a3a3' },
        axisLine: { lineStyle: { color: '#525252' } },
        splitLine: { lineStyle: { color: '#262626' } }, // neutral-800
        axisLabel: { color: '#a3a3a3' }
      },
      dataZoom: [
        {
          type: 'inside',
          start: 0,
          end: 100,
          moveOnMouseMove: false, // allow touch-drag to scrub instead of pan
          moveOnMouseWheel: false
        },
        {
          type: 'slider',
          start: 0,
          end: 100,
          handleIcon: 'path://M10.7,11.9v-1.3H9.3v1.3c-4.9,0.3-8.8,4.4-8.8,9.4c0,5,3.9,9.1,8.8,9.4v1.3h1.3v-1.3c4.9-0.3,8.8-4.4,8.8-9.4C19.5,16.3,15.6,12.2,10.7,11.9z M13.3,24.4H6.7V23h6.6V24.4z M13.3,19.6H6.7v-1.4h6.6V19.6z',
          handleSize: '80%',
          handleStyle: {
            color: '#fff',
            shadowBlur: 3,
            shadowColor: 'rgba(0, 0, 0, 0.6)',
            shadowOffsetX: 2,
            shadowOffsetY: 2
          },
          textStyle: { color: '#a3a3a3' },
          showDetail: false
        }
      ],
      series
    };
  }, [cleanPoints, pitTransform, lapsByColor, laps, selectedLapNumber]);

  // Update vertical sync markLine imperatively in merge mode so scrubbing never resets the chart or hides the tooltip
  useEffect(() => {
    const inst = chartRef.current?.getEchartsInstance();
    if (!inst || cleanPoints.length === 0) return;

    const currentMs = currentTime ? currentTime.getTime() : null;
    if (currentMs !== null && lastScrubbedMsRef.current === currentMs) {
      // Change originated from the chart's own axisPointer — axisPointer already marks the exact position
      return;
    }

    const syncMark = currentMs !== null ? [{ xAxis: pitTransform.toChartTime(currentMs) }] : [];
    try {
      inst.setOption({ series: [{ markLine: { data: syncMark } }] }, false);
    } catch {
      // Ignore if chart instance is mid-disposal
    }
  }, [currentTime, pitTransform, cleanPoints.length]);

  const onEvents = useMemo(() => ({
    datazoom: (params: any) => {
      const zoom = params.batch ? params.batch[0] : params;
      let start = zoom.start ?? 0;
      let end = zoom.end ?? 100;

      if (start === undefined && zoom.startValue !== undefined && points.length > 0) {
         start = (zoom.startValue / points.length) * 100;
         end = (zoom.endValue / points.length) * 100;
      }

      const startIdx = Math.floor((start / 100) * (points.length - 1));
      const endIdx = Math.ceil((end / 100) * (points.length - 1));
      
      if (onZoomChange) {
         onZoomChange(startIdx, endIdx);
      }
    },
    updateAxisPointer: (params: any) => {
      if (params.axesInfo && params.axesInfo[0] && params.axesInfo[0].value) {
        const chartTimeMs = params.axesInfo[0].value;
        const realTimeMs = pitTransform.toRealTime(chartTimeMs);
        lastScrubbedMsRef.current = realTimeMs;
        onTimeScrub(new Date(realTimeMs));
      }
    }
  }), [points.length, pitTransform, onZoomChange, onTimeScrub]);

  if (points.length === 0) {
    return <div className="flex items-center justify-center h-full text-neutral-500">No telemetry data available</div>;
  }

  return (
    <ReactECharts 
      ref={chartRef}
      key={`echart-lap-${selectedLapNumber ?? 'all'}-${lapsByColor ? 'color' : 'mono'}-${points.length}`}
      option={options} 
      style={{ height: '100%', width: '100%' }}
      notMerge={false}
      lazyUpdate={true}
      onEvents={onEvents}
    />
  );
}
