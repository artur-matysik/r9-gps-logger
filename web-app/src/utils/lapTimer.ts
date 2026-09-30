import * as turf from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { TrackPoint } from './telemetryParser';

export interface Lap {
  lapNumber: number;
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
 * Detects completed laps and sector split times using gate intersection math.
 * @param points Raw GPS telemetry stream
 * @param startFinish Start/Finish gate definition
 * @param sectors Ordered array of split gates dividing sectors
 */
export function detectLaps(points: TrackPoint[], startFinish: GateDef, sectors: GateDef[] = []): Lap[] {
  const laps: Lap[] = [];
  let currentLapPoints: TrackPoint[] = [];
  let lapCount = 0;
  let lastCrossTime: Date | null = null;

  // Number of timing sectors = split gates count + 1 (final split to S/F)
  const totalSectorsCount = sectors.length + 1;
  let currentSectorTimes: (number | null)[] = new Array(totalSectorsCount).fill(null);
  let lastSectorCrossTime: Date | null = null;
  
  if (points.length < 2) return [];

  currentLapPoints.push(points[0]);
  const MIN_LAP_TIME_MS = 10000; // 10 second false gate trigger filter

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    currentLapPoints.push(curr);

    const segment = turf.lineString([[prev.lng, prev.lat], [curr.lng, curr.lat]]);

    // Helper to calculate interpolated crossing timestamp
    const getExactCrossTime = (gateLine: Feature<LineString>): Date => {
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

    // 1. Check Sector Crossings (if we have started a lap)
    if (lastCrossTime !== null && sectors.length > 0) {
      sectors.forEach((sector, idx) => {
        const intersection = turf.lineIntersect(segment, sector.line);
        if (intersection.features.length > 0) {
          const crossTime = getExactCrossTime(sector.line);
          const refTime = lastSectorCrossTime || lastCrossTime;
          if (refTime) {
            const splitDurationMs = crossTime.getTime() - refTime.getTime();
            if (splitDurationMs > 1000) { // filter noise
              currentSectorTimes[idx] = splitDurationMs;
              lastSectorCrossTime = crossTime;
            }
          }
        }
      });
    }

    // 2. Check Start/Finish Crossing
    const sfIntersection = turf.lineIntersect(segment, startFinish.line);
    if (sfIntersection.features.length > 0) {
      const crossTime = getExactCrossTime(startFinish.line);
        
      if (lastCrossTime === null) {
        // First gate crossing marks the start of Lap 1
        lastCrossTime = crossTime;
        lastSectorCrossTime = crossTime;
        currentLapPoints = [curr];
        currentSectorTimes = new Array(totalSectorsCount).fill(null);
      } else {
        const lapTimeMs = crossTime.getTime() - lastCrossTime.getTime();
        
        if (lapTimeMs > MIN_LAP_TIME_MS) {
          lapCount++;
          
          // Compute final sector time (from last sector gate to S/F line)
          if (sectors.length > 0) {
            const refTime = lastSectorCrossTime || lastCrossTime;
            const finalSectorTime = crossTime.getTime() - refTime.getTime();
            currentSectorTimes[sectors.length] = finalSectorTime;
          }

          const speeds = currentLapPoints.map(p => p.speedKmH);
          laps.push({
            lapNumber: lapCount,
            startTime: lastCrossTime,
            endTime: crossTime,
            lapTimeMs,
            sectorTimesMs: [...currentSectorTimes],
            maxSpeedKmH: Math.max(...speeds),
            minSpeedKmH: Math.min(...speeds),
            avgSpeedKmH: speeds.reduce((a, b) => a + b, 0) / speeds.length,
            points: [...currentLapPoints]
          });
          
          lastCrossTime = crossTime;
          lastSectorCrossTime = crossTime;
          currentLapPoints = [curr];
          currentSectorTimes = new Array(totalSectorsCount).fill(null);
        }
      }
    }
  }

  return laps;
}

/**
 * Calculates theoretical optimal lap time from the best sector splits across all laps.
 */
export function calculateTheoreticalBest(laps: Lap[], numSectors: number): { optimalLapTimeMs: number; bestSectorsMs: (number | null)[] } | null {
  if (laps.length === 0 || numSectors === 0) return null;

  const bestSectorsMs: (number | null)[] = new Array(numSectors).fill(null);

  for (let s = 0; s < numSectors; s++) {
    let minSector = Infinity;
    for (const lap of laps) {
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
