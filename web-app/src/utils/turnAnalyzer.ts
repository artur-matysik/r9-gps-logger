import * as turf from '@turf/turf';
import type { TrackPoint } from './telemetryParser';
import { generateStartFinishGate as generateGateLine } from './lapTimer';
import type { TrackTurn, ReferenceLine, ApexType, TurnDirection } from './trackManager';

export interface TurnMetric {
  turnId: string;
  turnNumber: number;
  name: string;
  direction: TurnDirection;
  
  // Speeds
  entrySpeedKmH: number;
  minSpeedKmH: number;      // Lowest cornering speed
  exitSpeedKmH: number;
  
  // Timings
  entryTime: Date;
  exitTime: Date;
  durationMs: number;
  
  // Apex Analysis
  actualApexLngLat: [number, number];
  apexDistanceMeters: number; // Distance from actual apex to defined curb apex
  apexType: ApexType;         // 'early' | 'mid' | 'late'
  
  // Reference comparison (only populated if reference line exists)
  refEntrySpeedKmH?: number;
  refMinSpeedKmH?: number;
  refExitSpeedKmH?: number;
  deltaEntrySpeedKmH?: number; // entrySpeed - refEntry
  deltaMinSpeedKmH?: number;   // minSpeed - refMin
  deltaExitSpeedKmH?: number;  // exitSpeed - refExit
  guidanceAlerts?: string[];
}

/**
 * Analyzes turn metrics for a specific lap.
 */
export function analyzeLapTurns(
  lapPoints: TrackPoint[],
  turns: TrackTurn[],
  referenceLine?: ReferenceLine | null
): TurnMetric[] {
  if (lapPoints.length < 2 || !turns || turns.length === 0) {
    return [];
  }

  const results: TurnMetric[] = [];

  for (const turn of turns) {
    if (!turn.entryGate || !turn.exitGate || !turn.apex) continue;

    const entryLine = generateGateLine(turn.entryGate.centerLngLat, turn.entryGate.bearing, turn.entryGate.widthMeters);
    const exitLine = generateGateLine(turn.exitGate.centerLngLat, turn.exitGate.bearing, turn.exitGate.widthMeters);

    let entryIndex = -1;
    let entryTime: Date | null = null;
    let entrySpeedKmH = 0;

    let exitIndex = -1;
    let exitTime: Date | null = null;
    let exitSpeedKmH = 0;

    // 1. Scan for entry gate intersection
    for (let i = 1; i < lapPoints.length; i++) {
      const p1 = lapPoints[i - 1];
      const p2 = lapPoints[i];
      const seg = turf.lineString([[p1.lng, p1.lat], [p2.lng, p2.lat]]);
      const inter = turf.lineIntersect(seg, entryLine);

      if (inter.features.length > 0) {
        entryIndex = i;
        const pt1 = turf.point([p1.lng, p1.lat]);
        const pt2 = turf.point([p2.lng, p2.lat]);
        const ptInter = inter.features[0];
        const dTot = turf.distance(pt1, pt2);
        const dInter = turf.distance(pt1, ptInter);
        const ratio = dTot > 0 ? Math.min(Math.max(dInter / dTot, 0), 1) : 0;

        const timeMs = p1.time.getTime() + ratio * (p2.time.getTime() - p1.time.getTime());
        entryTime = new Date(timeMs);
        entrySpeedKmH = p1.speedKmH + ratio * (p2.speedKmH - p1.speedKmH);
        break;
      }
    }

    if (entryIndex === -1 || !entryTime) continue;

    // 2. Scan from entry forward for exit gate intersection
    for (let i = entryIndex; i < lapPoints.length; i++) {
      const p1 = lapPoints[i - 1];
      const p2 = lapPoints[i];
      const seg = turf.lineString([[p1.lng, p1.lat], [p2.lng, p2.lat]]);
      const inter = turf.lineIntersect(seg, exitLine);

      if (inter.features.length > 0) {
        exitIndex = i;
        const pt1 = turf.point([p1.lng, p1.lat]);
        const pt2 = turf.point([p2.lng, p2.lat]);
        const ptInter = inter.features[0];
        const dTot = turf.distance(pt1, pt2);
        const dInter = turf.distance(pt1, ptInter);
        const ratio = dTot > 0 ? Math.min(Math.max(dInter / dTot, 0), 1) : 0;

        const timeMs = p1.time.getTime() + ratio * (p2.time.getTime() - p1.time.getTime());
        exitTime = new Date(timeMs);
        exitSpeedKmH = p1.speedKmH + ratio * (p2.speedKmH - p1.speedKmH);
        break;
      }
    }

    if (exitIndex === -1 || !exitTime) continue;

    // 3. Extract points inside the turn
    const turnPoints = lapPoints.slice(entryIndex - 1, exitIndex + 1);
    if (turnPoints.length === 0) continue;

    // Find point of minimum speed (apex)
    let minSpeedPoint = turnPoints[0];
    let minSpeed = minSpeedPoint.speedKmH;

    for (const pt of turnPoints) {
      if (pt.speedKmH < minSpeed) {
        minSpeed = pt.speedKmH;
        minSpeedPoint = pt;
      }
    }

    const actualApexLngLat: [number, number] = [minSpeedPoint.lng, minSpeedPoint.lat];

    // Distance to defined curb apex
    const definedApexPt = turf.point(turn.apex.centerLngLat);
    const actualApexPt = turf.point(actualApexLngLat);
    const apexDistanceMeters = turf.distance(actualApexPt, definedApexPt, { units: 'meters' });

    // Apex Timing Classification (Early / Mid / Late)
    const entryCenterPt = turf.point(turn.entryGate.centerLngLat);
    const distEntryToActual = turf.distance(entryCenterPt, actualApexPt, { units: 'meters' });
    const distEntryToDefined = turf.distance(entryCenterPt, definedApexPt, { units: 'meters' });
    const deltaApexDistance = distEntryToActual - distEntryToDefined;

    let apexType: ApexType = 'mid';
    if (deltaApexDistance < -3.5) {
      apexType = 'early';
    } else if (deltaApexDistance > 3.5) {
      apexType = 'late';
    }

    const durationMs = Math.max(0, exitTime.getTime() - entryTime.getTime());

    const metric: TurnMetric = {
      turnId: turn.id,
      turnNumber: turn.turnNumber,
      name: turn.name,
      direction: turn.direction,
      entrySpeedKmH,
      minSpeedKmH: minSpeed,
      exitSpeedKmH,
      entryTime,
      exitTime,
      durationMs,
      actualApexLngLat,
      apexDistanceMeters,
      apexType
    };

    // 4. Reference Line Guidance (if reference line is loaded)
    if (referenceLine && referenceLine.points && referenceLine.points.length > 0) {
      const refPts = referenceLine.points;
      
      // Find reference speed near entry, apex, and exit
      const findClosestRefSpeed = (targetLngLat: [number, number]) => {
        let closestDist = Infinity;
        let speed = 0;
        const tPt = turf.point(targetLngLat);
        for (const rp of refPts) {
          const dist = turf.distance(tPt, turf.point([rp.lng, rp.lat]), { units: 'meters' });
          if (dist < closestDist) {
            closestDist = dist;
            speed = rp.speedKmH ?? 0;
          }
        }
        return speed;
      };

      const refEntry = findClosestRefSpeed(turn.entryGate.centerLngLat);
      const refMin = findClosestRefSpeed(turn.apex.centerLngLat);
      const refExit = findClosestRefSpeed(turn.exitGate.centerLngLat);

      if (refEntry > 0) {
        metric.refEntrySpeedKmH = refEntry;
        metric.deltaEntrySpeedKmH = entrySpeedKmH - refEntry;
      }
      if (refMin > 0) {
        metric.refMinSpeedKmH = refMin;
        metric.deltaMinSpeedKmH = minSpeed - refMin;
      }
      if (refExit > 0) {
        metric.refExitSpeedKmH = refExit;
        metric.deltaExitSpeedKmH = exitSpeedKmH - refExit;
      }

      // Generate coaching guidance messages
      const alerts: string[] = [];
      if (metric.deltaEntrySpeedKmH !== undefined && metric.deltaEntrySpeedKmH < -6) {
        alerts.push(`Entry speed ${Math.abs(metric.deltaEntrySpeedKmH).toFixed(1)} km/h below reference`);
      }
      if (apexDistanceMeters > 2.0) {
        alerts.push(`Wide on apex by ${apexDistanceMeters.toFixed(1)}m from curb`);
      }
      if (apexType === 'early') {
        alerts.push('Turned in too early (early apex)');
      } else if (apexType === 'late') {
        alerts.push('Late apex taken');
      }
      if (metric.deltaExitSpeedKmH !== undefined && metric.deltaExitSpeedKmH < -5) {
        alerts.push(`Exit speed ${Math.abs(metric.deltaExitSpeedKmH).toFixed(1)} km/h below reference`);
      }

      metric.guidanceAlerts = alerts;
    }

    results.push(metric);
  }

  // Sort turns in ascending turn number order
  return results.sort((a, b) => a.turnNumber - b.turnNumber);
}
