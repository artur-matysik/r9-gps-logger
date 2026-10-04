import type { TrackPoint } from './telemetryParser';

export interface PitInterval {
  startIndex: number;
  endIndex: number;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  offsetMs: number;
  transitionMs: number;
}

export interface PitTimeTransform {
  intervals: PitInterval[];
  totalExcisedMs: number;
  toChartTime: (realTimeMs: number) => number;
  toRealTime: (chartTimeMs: number) => number;
  filterCleanPoints: (points: TrackPoint[]) => TrackPoint[];
}

/**
 * Detects prolonged non-riding intervals (pit stops or data gaps) where the bike was stationary,
 * rolling very slowly (< minSpeedKmH), or logging was paused.
 *
 * @param points Sorted list of valid TrackPoints
 * @param minSpeedKmH Minimum speed threshold in km/h below which movement is considered idle
 * @param minDurationMs Minimum duration in ms (default 15s) to qualify as a pit stop
 * @param transitionMs Compressed transition duration in ms (default 2s) to show on chart
 */
export function createPitTimeTransform(
  points: TrackPoint[],
  minSpeedKmH: number = 10,
  minDurationMs: number = 15000,
  transitionMs: number = 2000
): PitTimeTransform {
  const identityTransform: PitTimeTransform = {
    intervals: [],
    totalExcisedMs: 0,
    toChartTime: (t) => t,
    toRealTime: (t) => t,
    filterCleanPoints: (pts) => pts,
  };

  if (!points || points.length < 2) {
    return identityTransform;
  }

  const rawIntervals: { startIndex: number; endIndex: number; startTimeMs: number; endTimeMs: number }[] = [];
  let inIdle = false;
  let idleStartIdx = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const isSlow = p.speedKmH < minSpeedKmH;

    // Check if there was a large time gap between consecutive points (logger paused or switched off)
    const hasJumpBefore = i > 0 && (p.time.getTime() - points[i - 1].time.getTime()) >= minDurationMs;

    if (hasJumpBefore) {
      if (inIdle) {
        // Close previous idle run up to i
        rawIntervals.push({
          startIndex: idleStartIdx,
          endIndex: i,
          startTimeMs: points[idleStartIdx].time.getTime(),
          endTimeMs: p.time.getTime()
        });
        inIdle = false;
      } else {
        rawIntervals.push({
          startIndex: i - 1,
          endIndex: i,
          startTimeMs: points[i - 1].time.getTime(),
          endTimeMs: p.time.getTime()
        });
      }
    }

    if (isSlow) {
      if (!inIdle) {
        inIdle = true;
        idleStartIdx = i;
      }
    } else {
      if (inIdle) {
        inIdle = false;
        const idleEndIdx = i;
        const duration = points[idleEndIdx].time.getTime() - points[idleStartIdx].time.getTime();
        if (duration >= minDurationMs) {
          rawIntervals.push({
            startIndex: idleStartIdx,
            endIndex: idleEndIdx,
            startTimeMs: points[idleStartIdx].time.getTime(),
            endTimeMs: points[idleEndIdx].time.getTime()
          });
        }
      }
    }
  }

  // Trailing idle period at the end of the session
  if (inIdle) {
    const idleEndIdx = points.length - 1;
    const duration = points[idleEndIdx].time.getTime() - points[idleStartIdx].time.getTime();
    if (duration >= minDurationMs) {
      rawIntervals.push({
        startIndex: idleStartIdx,
        endIndex: idleEndIdx,
        startTimeMs: points[idleStartIdx].time.getTime(),
        endTimeMs: points[idleEndIdx].time.getTime()
      });
    }
  }

  if (rawIntervals.length === 0) {
    return identityTransform;
  }

  // Merge overlapping or adjacent intervals
  const merged: { startIndex: number; endIndex: number; startTimeMs: number; endTimeMs: number }[] = [];
  for (const interval of rawIntervals) {
    if (merged.length === 0) {
      merged.push({ ...interval });
    } else {
      const prev = merged[merged.length - 1];
      if (interval.startTimeMs <= prev.endTimeMs + transitionMs) {
        prev.endIndex = Math.max(prev.endIndex, interval.endIndex);
        prev.endTimeMs = Math.max(prev.endTimeMs, interval.endTimeMs);
      } else {
        merged.push({ ...interval });
      }
    }
  }

  // Construct PitInterval array with excise offsets
  const intervals: PitInterval[] = [];
  for (const m of merged) {
    const durationMs = m.endTimeMs - m.startTimeMs;
    if (durationMs > transitionMs) {
      const effTransition = Math.min(transitionMs, durationMs);
      intervals.push({
        startIndex: m.startIndex,
        endIndex: m.endIndex,
        startTimeMs: m.startTimeMs,
        endTimeMs: m.endTimeMs,
        durationMs,
        transitionMs: effTransition,
        offsetMs: durationMs - effTransition
      });
    }
  }

  if (intervals.length === 0) {
    return identityTransform;
  }

  // Precompute cumulative offsets
  const cumulativeOffsets: number[] = new Array(intervals.length + 1).fill(0);
  for (let i = 0; i < intervals.length; i++) {
    cumulativeOffsets[i + 1] = cumulativeOffsets[i] + intervals[i].offsetMs;
  }
  const totalExcisedMs = cumulativeOffsets[intervals.length];

  // Precompute chart start and end times for each interval
  const chartIntervals = intervals.map((inv, i) => {
    const chartStart = inv.startTimeMs - cumulativeOffsets[i];
    const chartEnd = chartStart + inv.transitionMs;
    return { chartStart, chartEnd };
  });

  const toChartTime = (realTimeMs: number): number => {
    if (intervals.length === 0) return realTimeMs;
    if (realTimeMs < intervals[0].startTimeMs) {
      return realTimeMs;
    }

    for (let i = 0; i < intervals.length; i++) {
      const inv = intervals[i];
      const cumOffset = cumulativeOffsets[i];

      if (realTimeMs < inv.startTimeMs) {
        return realTimeMs - cumOffset;
      }

      if (realTimeMs <= inv.endTimeMs) {
        // Inside interval: linearly map durationMs into transitionMs
        const frac = inv.durationMs > 0 ? (realTimeMs - inv.startTimeMs) / inv.durationMs : 0;
        return (inv.startTimeMs - cumOffset) + (frac * inv.transitionMs);
      }
    }

    return realTimeMs - totalExcisedMs;
  };

  const toRealTime = (chartTimeMs: number): number => {
    if (intervals.length === 0) return chartTimeMs;
    if (chartTimeMs < chartIntervals[0].chartStart) {
      return chartTimeMs;
    }

    for (let i = 0; i < intervals.length; i++) {
      const inv = intervals[i];
      const ci = chartIntervals[i];
      const cumOffset = cumulativeOffsets[i];

      if (chartTimeMs < ci.chartStart) {
        return chartTimeMs + cumOffset;
      }

      if (chartTimeMs <= ci.chartEnd) {
        const frac = inv.transitionMs > 0 ? (chartTimeMs - ci.chartStart) / inv.transitionMs : 0;
        return inv.startTimeMs + (frac * inv.durationMs);
      }
    }

    return chartTimeMs + totalExcisedMs;
  };

  const filterCleanPoints = (pts: TrackPoint[]): TrackPoint[] => {
    if (intervals.length === 0) return pts;

    const result: TrackPoint[] = [];
    let currentIntervalIdx = 0;

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const t = p.time.getTime();

      // Advance interval pointer
      while (currentIntervalIdx < intervals.length && t > intervals[currentIntervalIdx].endTimeMs) {
        currentIntervalIdx++;
      }

      if (currentIntervalIdx >= intervals.length) {
        result.push(p);
        continue;
      }

      const inv = intervals[currentIntervalIdx];
      if (t < inv.startTimeMs) {
        result.push(p);
      } else if (t >= inv.startTimeMs && t <= inv.endTimeMs) {
        // Only keep start boundary, lowest point, and end boundary of the pit interval
        if (i === inv.startIndex || i === inv.endIndex || i === Math.floor((inv.startIndex + inv.endIndex) / 2)) {
          result.push(p);
        }
      }
    }

    return result;
  };

  return {
    intervals,
    totalExcisedMs,
    toChartTime,
    toRealTime,
    filterCleanPoints
  };
}
