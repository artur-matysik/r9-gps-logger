import * as turf from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { TrackPoint } from './telemetryParser';
import { generateStartFinishGate as generateGateLine } from './lapTimer';
import type { TrackTurn, ReferenceLine, TurnDirection } from './trackManager';

export interface TurnMetric {
  turnId: string;
  turnNumber: number;
  name: string;
  direction: TurnDirection;
  
  // Speeds
  entrySpeedKmH: number;
  midpointSpeedKmH: number;   // Speed at midpoint along turn path
  minSpeedKmH: number;      // Lowest cornering speed
  exitSpeedKmH: number;
  turnPoints?: TrackPoint[];
  
  // Timings
  entryTime: Date;
  exitTime: Date;
  durationMs: number;
  
  // Apex Analysis
  actualApexLngLat: [number, number];
  apexDistanceMeters: number; // Distance from actual apex to defined curb apex
  
  // Reference comparison (only populated if reference line exists)
  refEntrySpeedKmH?: number;
  refMinSpeedKmH?: number;
  refExitSpeedKmH?: number;
  deltaEntrySpeedKmH?: number; // entrySpeed - refEntry
  deltaMinSpeedKmH?: number;   // minSpeed - refMin
  deltaExitSpeedKmH?: number;  // exitSpeed - refExit
  guidanceAlerts?: string[];
}

function interpolateGateCrossing(
  points: { lat: number; lng: number; speedKmH?: number; time?: Date }[],
  gateLine: Feature<LineString>,
  startIndex: number = 1
): { index: number; speedKmH: number; time?: Date } | null {
  for (let i = startIndex; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    const seg = turf.lineString([[p1.lng, p1.lat], [p2.lng, p2.lat]]);
    const inter = turf.lineIntersect(seg, gateLine);

    if (inter.features.length > 0) {
      const pt1 = turf.point([p1.lng, p1.lat]);
      const pt2 = turf.point([p2.lng, p2.lat]);
      const ptInter = inter.features[0];
      const dTot = turf.distance(pt1, pt2);
      const dInter = turf.distance(pt1, ptInter);
      const ratio = dTot > 0 ? Math.min(Math.max(dInter / dTot, 0), 1) : 0;

      const p1Speed = p1.speedKmH ?? 0;
      const p2Speed = p2.speedKmH ?? 0;
      const speedKmH = p1Speed + ratio * (p2Speed - p1Speed);
      let time: Date | undefined;
      if (p1.time && p2.time) {
        time = new Date(p1.time.getTime() + ratio * (p2.time.getTime() - p1.time.getTime()));
      }
      return { index: i, speedKmH, time };
    }
  }
  return null;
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
    if (turn.enabled === false) continue;
    if (!turn.entryGate || !turn.exitGate || !turn.apex) continue;

    const entryLine = generateGateLine(turn.entryGate.centerLngLat, turn.entryGate.bearing, turn.entryGate.widthMeters);
    const exitLine = generateGateLine(turn.exitGate.centerLngLat, turn.exitGate.bearing, turn.exitGate.widthMeters);

    // 1. Scan for entry gate intersection
    const entryCross = interpolateGateCrossing(lapPoints, entryLine, 1);
    if (!entryCross || !entryCross.time) continue;
    const entryIndex = entryCross.index;
    const entryTime = entryCross.time;
    const entrySpeedKmH = entryCross.speedKmH;

    // 2. Scan from entry forward for exit gate intersection
    const exitCross = interpolateGateCrossing(lapPoints, exitLine, entryIndex);
    if (!exitCross || !exitCross.time) continue;
    const exitIndex = exitCross.index;
    const exitTime = exitCross.time;
    const exitSpeedKmH = exitCross.speedKmH;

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

    const durationMs = Math.max(0, exitTime.getTime() - entryTime.getTime());

    // Calculate midpoint speed along the turn trajectory
    let midpointSpeedKmH = minSpeed;
    if (turnPoints.length > 2) {
      let totalDist = 0;
      const dists = [0];
      for (let j = 1; j < turnPoints.length; j++) {
        const d = turf.distance(
          turf.point([turnPoints[j - 1].lng, turnPoints[j - 1].lat]),
          turf.point([turnPoints[j].lng, turnPoints[j].lat]),
          { units: 'meters' }
        );
        totalDist += d;
        dists.push(totalDist);
      }
      const halfDist = totalDist / 2;
      let closestIdx = 0;
      let minDiff = Infinity;
      for (let j = 0; j < dists.length; j++) {
        const diff = Math.abs(dists[j] - halfDist);
        if (diff < minDiff) {
          minDiff = diff;
          closestIdx = j;
        }
      }
      midpointSpeedKmH = turnPoints[closestIdx].speedKmH;
    } else if (turnPoints.length > 0) {
      midpointSpeedKmH = turnPoints[Math.floor(turnPoints.length / 2)].speedKmH;
    }

    const metric: TurnMetric = {
      turnId: turn.id,
      turnNumber: turn.turnNumber,
      name: turn.name,
      direction: turn.direction,
      entrySpeedKmH,
      midpointSpeedKmH,
      minSpeedKmH: minSpeed,
      exitSpeedKmH,
      entryTime,
      exitTime,
      durationMs,
      actualApexLngLat,
      apexDistanceMeters,
      turnPoints
    };

    // 4. Reference Line Guidance (if reference line is loaded)
    if (referenceLine && referenceLine.points && referenceLine.points.length > 1) {
      const refPts = referenceLine.points;

      // Find reference speed using exact gate line crossings
      const refEntryCross = interpolateGateCrossing(refPts, entryLine, 1);
      const refExitCross = refEntryCross
        ? interpolateGateCrossing(refPts, exitLine, refEntryCross.index)
        : interpolateGateCrossing(refPts, exitLine, 1);

      let refEntry = refEntryCross ? refEntryCross.speedKmH : null;
      let refExit = refExitCross ? refExitCross.speedKmH : null;
      let refMin: number | null = null;

      if (refEntryCross && refExitCross && refExitCross.index >= refEntryCross.index) {
        const refTurnPts = refPts.slice(refEntryCross.index - 1, refExitCross.index + 1);
        if (refTurnPts.length > 0) {
          refMin = Math.min(...refTurnPts.map(p => p.speedKmH ?? 0));
        }
      }

      // Fallback helper if gate line was not cleanly crossed by reference points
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

      if (refEntry === null) refEntry = findClosestRefSpeed(turn.entryGate.centerLngLat);
      if (refExit === null) refExit = findClosestRefSpeed(turn.exitGate.centerLngLat);
      if (refMin === null) refMin = findClosestRefSpeed(turn.apex.centerLngLat);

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

      // Generate coaching guidance messages (entry and exit speed only)
      const alerts: string[] = [];
      if (metric.deltaEntrySpeedKmH !== undefined && metric.deltaEntrySpeedKmH < -5) {
        alerts.push(`Entry speed ${Math.abs(metric.deltaEntrySpeedKmH).toFixed(1)} km/h below reference`);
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
