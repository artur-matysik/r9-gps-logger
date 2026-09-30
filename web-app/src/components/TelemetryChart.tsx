import { useMemo } from 'react';
import ReactECharts from 'echarts-for-react';
import type { TrackPoint } from '../utils/telemetryParser';

interface TelemetryChartProps {
  points: TrackPoint[];
  currentTime: Date | null;
  onTimeScrub: (time: Date) => void;
  onZoomChange?: (startIdx: number, endIdx: number) => void;
}

export default function TelemetryChart({ points, currentTime, onTimeScrub, onZoomChange }: TelemetryChartProps) {
  
  const options = useMemo(() => {
    if (points.length === 0) return {};

    const valid = points.filter(p => p.time instanceof Date && !isNaN(p.time.getTime()) && !isNaN(p.speedKmH));
    if (valid.length === 0) return {};

    // Guard against any corrupted date timestamps (anchor to session median year)
    const baseYear = valid[Math.floor(valid.length / 2)].time.getUTCFullYear();
    const cleanPoints = valid.filter(p => Math.abs(p.time.getUTCFullYear() - baseYear) <= 1);
    cleanPoints.sort((a, b) => a.time.getTime() - b.time.getTime());

    const data = cleanPoints.map(p => [
      p.time.getTime(), // X-axis (time in ms)
      Math.round(p.speedKmH * 10) / 10 // Y-axis (speed in km/h)
    ]);

    // Find the index of the currentTime to draw a vertical sync line (markLine)
    let syncMark: { xAxis: number }[] = [];
    if (currentTime) {
      syncMark = [{ xAxis: currentTime.getTime() }];
    }

    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { 
          type: 'cross',
          handle: { show: true, size: 40, margin: 40 }
        },
        formatter: (params: any) => {
          if (params[0] && params[0].value) {
            const timeMs = params[0].value[0];
            const speed = params[0].value[1];
            const date = new Date(timeMs);
            return `${date.toISOString().substring(11, 23)}<br/>Speed: ${speed} km/h`;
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
          moveOnMouseMove: false, // allow touch-drag to scrub instead of pan
          moveOnMouseWheel: false
        },
        {
          type: 'slider',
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
      series: [
        {
          name: 'Speed',
          type: 'line',
          smooth: true,
          symbol: 'none',
          sampling: 'lttb',
          itemStyle: { color: '#ef4444' }, // red-500
          areaStyle: {
            color: {
              type: 'linear',
              x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(239, 68, 68, 0.5)' },
                { offset: 1, color: 'rgba(239, 68, 68, 0.05)' }
              ]
            }
          },
          data: data,
          markLine: {
            symbol: ['none', 'none'],
            label: { show: false },
            lineStyle: { color: '#ffffff', width: 1, type: 'solid' },
            data: syncMark,
            animation: false // prevent lag when scrubbing
          }
        }
      ]
    };
  }, [points, currentTime, onTimeScrub]);

  if (points.length === 0) {
    return <div className="flex items-center justify-center h-full text-neutral-500">No telemetry data available</div>;
  }

  const onEvents = {
    datazoom: (params: any) => {
      // ECharts datazoom can come in batch or direct
      const zoom = params.batch ? params.batch[0] : params;
      let start = zoom.start ?? 0;
      let end = zoom.end ?? 100;

      // Handle inside zoom vs slider zoom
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
        onTimeScrub(new Date(params.axesInfo[0].value));
      }
    }
  };

  return (
    <ReactECharts 
      option={options} 
      style={{ height: '100%', width: '100%' }}
      notMerge={false}
      lazyUpdate={true}
      onEvents={onEvents}
    />
  );
}
