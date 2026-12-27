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
  maxApproachSpeedKmH: number; // Peak speed on approach straight before turn entry
  entrySpeedKmH: number;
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
  refDurationMs?: number;
  deltaDurationMs?: number;    // durationMs - refDurationMs (negative = faster/shorter than ref)
  refMaxApproachSpeedKmH?: number;
  deltaMaxApproachSpeedKmH?: number; // maxApproachSpeed - refMaxApproach
  refEntrySpeedKmH?: number;
  refMinSpeedKmH?: number;
  refExitSpeedKmH?: number;
  deltaEntrySpeedKmH?: number; // entrySpeed - refEntry
  deltaMinSpeedKmH?: number;   // minSpeed - refMin
  deltaExitSpeedKmH?: number;  // exitSpeed - refExit
}

function interpolateGateCrossing(
  points: { lat: number; lng: number; speedKmH?: number; time?: Date; timeMs?: number }[],
  gateLine: Feature<LineString>,
  startIndex: number = 1
): { index: number; speedKmH: number; time?: Date; timeMs?: number; lngLat: [number, number] } | null {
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
      let timeMs: number | undefined;
      if (typeof p1.timeMs === 'number' && typeof p2.timeMs === 'number') {
        timeMs = p1.timeMs + ratio * (p2.timeMs - p1.timeMs);
      }
      const coords = ptInter.geometry.coordinates as [number, number];
      return { index: i, speedKmH, time, timeMs, lngLat: coords };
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
  const orderedTurns = [...turns].sort((a, b) => a.turnNumber - b.turnNumber);

  let prevExitIndex = 0;
  let prevRefExitIndex = 0;

  for (const turn of orderedTurns) {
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

    // 1b. Max speed before the turn (from previous turn's exit gate — or lap start for Turn 1 — up to this turn's entry gate)
    const approachStartIdx = prevExitIndex <= entryIndex ? prevExitIndex : 0;
    let maxApproachSpeedKmH = entrySpeedKmH;
    for (let k = approachStartIdx; k < entryIndex; k++) {
      const spd = lapPoints[k]?.speedKmH ?? 0;
      if (spd > maxApproachSpeedKmH) maxApproachSpeedKmH = spd;
    }

    // 2. Scan from entry forward for exit gate intersection
    const exitCross = interpolateGateCrossing(lapPoints, exitLine, entryIndex);
    if (!exitCross || !exitCross.time) continue;
    const exitIndex = exitCross.index;
    const exitTime = exitCross.time;
    const exitSpeedKmH = exitCross.speedKmH;
    prevExitIndex = exitIndex;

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

    const metric: TurnMetric = {
      turnId: turn.id,
      turnNumber: turn.turnNumber,
      name: turn.name,
      direction: turn.direction,
      maxApproachSpeedKmH,
      entrySpeedKmH,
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

      let refMaxApproach: number | null = null;
      let refEntry = refEntryCross ? refEntryCross.speedKmH : null;
      let refExit = refExitCross ? refExitCross.speedKmH : null;
      let refMin: number | null = null;
      let refDurationMs: number | null = null;

      if (refEntryCross) {
        const refApproachStart = prevRefExitIndex <= refEntryCross.index ? prevRefExitIndex : 0;
        let refMax = refEntryCross.speedKmH;
        for (let k = refApproachStart; k < refEntryCross.index; k++) {
          const spd = refPts[k]?.speedKmH ?? 0;
          if (spd > refMax) refMax = spd;
        }
        refMaxApproach = refMax;
      }
      if (refExitCross) {
        prevRefExitIndex = refExitCross.index;
      }

      if (refEntryCross && refExitCross && refExitCross.index >= refEntryCross.index) {
        const refTurnPts = refPts.slice(refEntryCross.index - 1, refExitCross.index + 1);
        if (refTurnPts.length > 0) {
          refMin = Math.min(...refTurnPts.map(p => p.speedKmH ?? 0));
        }

        if (typeof refEntryCross.timeMs === 'number' && typeof refExitCross.timeMs === 'number' && refExitCross.timeMs > refEntryCross.timeMs) {
          refDurationMs = refExitCross.timeMs - refEntryCross.timeMs;
        } else {
          // Estimate duration from segment distances and speeds for legacy reference lines without timeMs
          const segNodes: { lng: number; lat: number; speedKmH: number }[] = [
            { lng: refEntryCross.lngLat[0], lat: refEntryCross.lngLat[1], speedKmH: refEntryCross.speedKmH },
            ...refPts.slice(refEntryCross.index, refExitCross.index).map(p => ({
              lng: p.lng,
              lat: p.lat,
              speedKmH: p.speedKmH ?? 0
            })),
            { lng: refExitCross.lngLat[0], lat: refExitCross.lngLat[1], speedKmH: refExitCross.speedKmH }
          ];
          let estMs = 0;
          for (let k = 1; k < segNodes.length; k++) {
            const a = segNodes[k - 1];
            const b = segNodes[k];
            const distM = turf.distance(turf.point([a.lng, a.lat]), turf.point([b.lng, b.lat]), { units: 'meters' });
            const avgMsSpeed = ((a.speedKmH + b.speedKmH) / 2) / 3.6;
            if (avgMsSpeed > 0.5 && distM > 0) {
              estMs += (distM / avgMsSpeed) * 1000;
            }
          }
          if (estMs > 0) {
            refDurationMs = estMs;
          }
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

      if (refDurationMs !== null && refDurationMs > 0 && durationMs > 0) {
        metric.refDurationMs = refDurationMs;
        metric.deltaDurationMs = durationMs - refDurationMs;
      }
      if (refMaxApproach !== null && refMaxApproach > 0) {
        metric.refMaxApproachSpeedKmH = refMaxApproach;
        metric.deltaMaxApproachSpeedKmH = maxApproachSpeedKmH - refMaxApproach;
      }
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
    }

    results.push(metric);
  }

  // Sort turns in ascending turn number order
  return results.sort((a, b) => a.turnNumber - b.turnNumber);
}
