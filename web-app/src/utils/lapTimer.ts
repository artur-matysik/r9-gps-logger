import * as turf from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { TrackPoint } from './telemetryParser';

export interface Lap {
  lapNumber: number;
  lapType?: 'regular' | 'pre-lap' | 'post-lap';
  label?: string;
  startTime: Date;
  endTime: Date;
  lapTimeMs: number;
  sectorTimesMs: (number | null)[]; // S1, S2, ..., SN (where N = splitGates.length + 1)
  maxSpeedKmH: number;
  minSpeedKmH: number;
  avgSpeedKmH: number;
  points: TrackPoint[];
}

export interface GateDef {
  id: string;
  line: Feature<LineString>;
  bearing: number;
  widthMeters?: number;
}

export function generateGateLine(centerLngLat: [number, number], bearing: number, widthMeters: number = 20): Feature<LineString> {
  const center = turf.point(centerLngLat);
  const angle1 = (bearing + 90) % 360;
  const angle2 = (bearing - 90 + 360) % 360;
  const p1 = turf.destination(center, widthMeters / 2, angle1, { units: 'meters' });
  const p2 = turf.destination(center, widthMeters / 2, angle2, { units: 'meters' });
  return turf.lineString([p1.geometry.coordinates, p2.geometry.coordinates]);
}

// Retain alias for any existing imports
export const generateStartFinishGate = generateGateLine;

export function getBearing(p1: TrackPoint, p2: TrackPoint): number {
  return turf.bearing(
    turf.point([p1.lng, p1.lat]),
    turf.point([p2.lng, p2.lat])
  );
}

export function formatLapTime(ms: number | null): string {
  if (ms === null || isNaN(ms)) return '--:--.---';
  const totalSeconds = ms / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const milliseconds = Math.floor(ms % 1000);
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${milliseconds.toString().padStart(3, '0')}`;
}

export function formatSectorTime(ms: number | null): string {
  if (ms === null || isNaN(ms)) return '--.--';
  return (ms / 1000).toFixed(3);
}

/**
 * Detects completed laps, pre-laps (from start of logging or after gap to S/F),
 * and post-laps (from last S/F to end of logging or gap beginning).
 * 
 * @param points Raw GPS telemetry stream
 * @param startFinish Start/Finish gate definition
 * @param sectors Ordered array of split gates dividing sectors
 */
export function detectLaps(points: TrackPoint[], startFinish: GateDef, sectors: GateDef[] = []): Lap[] {
  if (points.length < 2) return [];

  // Filter valid points with valid date and coordinates
  const cleanPoints = points.filter(p => p.time instanceof Date && !isNaN(p.time.getTime()) && !isNaN(p.lat) && !isNaN(p.lng));
  if (cleanPoints.length < 2) return [];

  const laps: Lap[] = [];
  const totalSectorsCount = sectors.length + 1;
  const MIN_LAP_TIME_MS = 10000; // 10 second false gate trigger filter

  // Helper to calculate interpolated crossing timestamp
  const getExactCrossTime = (prev: TrackPoint, curr: TrackPoint, gateLine: Feature<LineString>): Date => {
    const segment = turf.lineString([[prev.lng, prev.lat], [curr.lng, curr.lat]]);
    const inter = turf.lineIntersect(segment, gateLine);
    if (inter.features.length > 0) {
      const ptPrev = turf.point([prev.lng, prev.lat]);
      const ptCurr = turf.point([curr.lng, curr.lat]);
      const ptInter = inter.features[0];
      const dTot = turf.distance(ptPrev, ptCurr);
      const dInter = turf.distance(ptPrev, ptInter);
      const ratio = dTot > 0 ? Math.min(Math.max(dInter / dTot, 0), 1) : 0;
      const timeMs = prev.time.getTime() + ratio * (curr.time.getTime() - prev.time.getTime());
      return new Date(timeMs);
    }
    return curr.time;
  };

  // Helper to build a lap object
  const createLap = (
    lapNumber: number,
    lapType: 'regular' | 'pre-lap' | 'post-lap',
    label: string,
    startTime: Date,
    endTime: Date,
    lapPoints: TrackPoint[],
    sectorTimes: (number | null)[]
  ): Lap => {
    const speeds = lapPoints.map(p => p.speedKmH);
    return {
      lapNumber,
      lapType,
      label,
      startTime,
      endTime,
      lapTimeMs: Math.max(0, endTime.getTime() - startTime.getTime()),
      sectorTimesMs: sectorTimes,
      maxSpeedKmH: speeds.length > 0 ? Math.max(...speeds) : 0,
      minSpeedKmH: speeds.length > 0 ? Math.min(...speeds) : 0,
      avgSpeedKmH: speeds.length > 0 ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0,
      points: lapPoints
    };
  };

  // Find all verified Start/Finish crossings across the session
  interface CrossingInfo {
    crossTime: Date;
    pointIndex: number;
  }
  const crossings: CrossingInfo[] = [];

  for (let i = 1; i < cleanPoints.length; i++) {
    const prev = cleanPoints[i - 1];
    const curr = cleanPoints[i];
    const segment = turf.lineString([[prev.lng, prev.lat], [curr.lng, curr.lat]]);
    const sfIntersection = turf.lineIntersect(segment, startFinish.line);

    if (sfIntersection.features.length > 0) {
      const crossTime = getExactCrossTime(prev, curr, startFinish.line);
      if (crossings.length === 0) {
        crossings.push({ crossTime, pointIndex: i });
      } else {
        const lastCrossTime = crossings[crossings.length - 1].crossTime;
        if (crossTime.getTime() - lastCrossTime.getTime() > MIN_LAP_TIME_MS) {
          crossings.push({ crossTime, pointIndex: i });
        }
      }
    }
  }

  if (crossings.length === 0) {
    // No S/F crossing in this session -> treat as a single Pre-Lap
    laps.push(createLap(
      0,
      'pre-lap',
      'Pre-Lap',
      cleanPoints[0].time,
      cleanPoints[cleanPoints.length - 1].time,
      cleanPoints,
      new Array(totalSectorsCount).fill(null)
    ));
    return laps;
  }

  // 1. Pre-Lap: from start of logging up to the first S/F crossing
  const firstCrossing = crossings[0];
  if (firstCrossing.pointIndex > 1) {
    const prePoints = cleanPoints.slice(0, firstCrossing.pointIndex + 1);
    laps.push(createLap(
      0,
      'pre-lap',
      'Pre-Lap',
      cleanPoints[0].time,
      firstCrossing.crossTime,
      prePoints,
      new Array(totalSectorsCount).fill(null)
    ));
  }

  // 2. Regular Laps: between consecutive S/F crossings
  for (let c = 0; c < crossings.length - 1; c++) {
    const cStart = crossings[c];
    const cEnd = crossings[c + 1];
    const lapNumber = c + 1;

    const lapPoints = cleanPoints.slice(cStart.pointIndex, cEnd.pointIndex + 1);
    const sectorTimes: (number | null)[] = new Array(totalSectorsCount).fill(null);

    // Detect sector crossings within this lap
    if (sectors.length > 0) {
      let lastSecCrossTime = cStart.crossTime;
      for (let pIdx = 1; pIdx < lapPoints.length; pIdx++) {
        const pPrev = lapPoints[pIdx - 1];
        const pCurr = lapPoints[pIdx];
        const seg = turf.lineString([[pPrev.lng, pPrev.lat], [pCurr.lng, pCurr.lat]]);

        sectors.forEach((sec, secIdx) => {
          if (sectorTimes[secIdx] !== null) return; // sector already crossed
          const secInter = turf.lineIntersect(seg, sec.line);
          if (secInter.features.length > 0) {
            const sCrossTime = getExactCrossTime(pPrev, pCurr, sec.line);
            const splitDuration = sCrossTime.getTime() - lastSecCrossTime.getTime();
            if (splitDuration > 1000) {
              sectorTimes[secIdx] = splitDuration;
              lastSecCrossTime = sCrossTime;
            }
          }
        });
      }
      // Final sector from last crossed sector (or lap start) to lap end
      sectorTimes[sectors.length] = cEnd.crossTime.getTime() - lastSecCrossTime.getTime();
    }

    laps.push(createLap(
      lapNumber,
      'regular',
      `Lap ${lapNumber}`,
      cStart.crossTime,
      cEnd.crossTime,
      lapPoints,
      sectorTimes
    ));
  }

  // 3. Post-Lap: from final S/F crossing to end of logging
  const lastCrossing = crossings[crossings.length - 1];
  if (cleanPoints.length - 1 - lastCrossing.pointIndex > 1) {
    const postPoints = cleanPoints.slice(lastCrossing.pointIndex);
    laps.push(createLap(
      -1,
      'post-lap',
      'Post-Lap',
      lastCrossing.crossTime,
      cleanPoints[cleanPoints.length - 1].time,
      postPoints,
      new Array(totalSectorsCount).fill(null)
    ));
  }

  return laps;
}

/**
 * Calculates theoretical optimal lap time from the best sector splits across all laps.
 */
export function calculateTheoreticalBest(laps: Lap[], numSectors: number): { optimalLapTimeMs: number; bestSectorsMs: (number | null)[] } | null {
  const regularLaps = laps.filter(l => l.lapType !== 'pre-lap' && l.lapType !== 'post-lap' && l.lapNumber > 0);
  if (regularLaps.length === 0 || numSectors === 0) return null;

  const bestSectorsMs: (number | null)[] = new Array(numSectors).fill(null);

  for (let s = 0; s < numSectors; s++) {
    let minSector = Infinity;
    for (const lap of regularLaps) {
      const time = lap.sectorTimesMs[s];
      if (time !== null && time !== undefined && time > 0 && time < minSector) {
        minSector = time;
      }
    }
    if (minSector !== Infinity) {
      bestSectorsMs[s] = minSector;
    }
  }

  const allSectorsHaveTime = bestSectorsMs.every(t => t !== null && t > 0);
  if (!allSectorsHaveTime) return null;

  const optimalLapTimeMs = bestSectorsMs.reduce((sum, cur) => sum! + cur!, 0)!;
  return { optimalLapTimeMs, bestSectorsMs };
}
