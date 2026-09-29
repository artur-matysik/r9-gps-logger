import * as turf from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { TrackPoint } from './telemetryParser';

export interface Lap {
  lapNumber: number;
  startTime: Date;
  endTime: Date;
  lapTimeMs: number;
  sectorTimesMs: (number | null)[];
  maxSpeedKmH: number;
  minSpeedKmH: number;
  avgSpeedKmH: number;
  points: TrackPoint[];
}

export interface GateDef {
  id: string;
  line: Feature<LineString>;
  bearing: number;
}

export function generateStartFinishGate(centerLngLat: [number, number], bearing: number, widthMeters: number = 40): Feature<LineString> {
  const center = turf.point(centerLngLat);
  const angle1 = (bearing + 90) % 360;
  const angle2 = (bearing - 90 + 360) % 360;
  const p1 = turf.destination(center, widthMeters / 2, angle1, { units: 'meters' });
  const p2 = turf.destination(center, widthMeters / 2, angle2, { units: 'meters' });
  return turf.lineString([p1.geometry.coordinates, p2.geometry.coordinates]);
}

export function getBearing(p1: TrackPoint, p2: TrackPoint): number {
  return turf.bearing(
    turf.point([p1.lng, p1.lat]),
    turf.point([p2.lng, p2.lat])
  );
}

export function formatLapTime(ms: number | null): string {
  if (ms === null || isNaN(ms)) return '--:--.---';
  const date = new Date(ms);
  const minutes = date.getUTCMinutes().toString().padStart(2, '0');
  const seconds = date.getUTCSeconds().toString().padStart(2, '0');
  const milliseconds = date.getUTCMilliseconds().toString().padStart(3, '0');
  return `${minutes}:${seconds}.${milliseconds}`;
}

export function detectLaps(points: TrackPoint[], startFinish: GateDef, sectors: GateDef[] = []): Lap[] {
  const laps: Lap[] = [];
  let currentLapPoints: TrackPoint[] = [];
  let lapCount = 0;
  let lastCrossTime: Date | null = null;
  let currentSectorTimes: (number | null)[] = new Array(sectors.length).fill(null);
  let lastSectorCrossTime: Date | null = null;
  
  if (points.length < 2) return [];

  currentLapPoints.push(points[0]);
  const MIN_LAP_TIME_MS = 10000; 

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    currentLapPoints.push(curr);

    const segment = turf.lineString([ [prev.lng, prev.lat], [curr.lng, curr.lat] ]);

    // 1. Check Sector Crossings (if we have started a lap)
    if (lastCrossTime !== null) {
      sectors.forEach((sector, idx) => {
        const intersection = turf.lineIntersect(segment, sector.line);
        if (intersection.features.length > 0) {
           // Record split time since last valid time (either start of lap or previous sector)
           const refTime = lastSectorCrossTime || lastCrossTime;
           if (refTime) {
              currentSectorTimes[idx] = curr.time.getTime() - refTime.getTime();
              lastSectorCrossTime = curr.time;
           }
        }
      });
    }

    // 2. Check Start/Finish Crossing
    const sfIntersection = turf.lineIntersect(segment, startFinish.line);
    if (sfIntersection.features.length > 0) {
      const crossTime = curr.time;
        
        if (lastCrossTime === null) {
           lastCrossTime = crossTime;
           lastSectorCrossTime = crossTime;
           currentLapPoints = [curr];
           currentSectorTimes = new Array(sectors.length).fill(null);
        } else {
           const lapTimeMs = crossTime.getTime() - lastCrossTime.getTime();
           
           if (lapTimeMs > MIN_LAP_TIME_MS) {
              lapCount++;
              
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
              currentSectorTimes = new Array(sectors.length).fill(null);
           }
        }
    }
  }

  return laps;
}
