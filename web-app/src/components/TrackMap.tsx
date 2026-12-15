/// <reference types="@types/google.maps" />
import { useEffect, useRef, useState } from 'react';
import { APIProvider, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';
import type { TrackPoint } from '../utils/telemetryParser';
import type { GateDef, Lap } from '../utils/lapTimer';
import { generateGateLine } from '../utils/lapTimer';
import type { TrackSector, TrackTurn, ReferenceLine } from '../utils/trackManager';
import { getLapColor } from '../utils/lapColors';
import * as turf from '@turf/turf';

interface TrackMapProps {
  points: TrackPoint[];
  gateDef: GateDef | null;
  sectors?: TrackSector[];
  turns?: TrackTurn[];
  referenceLine?: ReferenceLine | null;
  selectedTurnId?: string | null;
  selectedSectorNumber?: number | null;
  activeTab?: string;
  showTrackLayout?: boolean; // Toggle to display turn/sector layout on map
  currentTime: Date | null;
  isEditing?: boolean;
  editingTarget?: {
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  };
  mapOffset?: { lat: number; lng: number };
  focusKey?: string | number;
  highlightRange?: [number, number] | null;
  laps?: Lap[];
  lapsByColor?: boolean;
  selectedLapNumber?: number | null;
  lineWidth?: number;
  refLineWidth?: number;
  refLineOpacity?: number;
  refLineStyle?: 'solid' | 'dashed';
  refLineColor?: string;
  onMapClick: (lat: number, lng: number) => void;
  onCenterDrag?: (lat: number, lng: number) => void;
  onApexDrag?: (turnId: string, lat: number, lng: number) => void;
  onTurnGateDrag?: (turnId: string, gateType: 'entry' | 'exit', lat: number, lng: number) => void;
}

const MapOverlays = ({ 
  points, 
  gateDef, 
  sectors = [], 
  turns = [], 
  referenceLine, 
  selectedTurnId,
  selectedSectorNumber,
  activeTab,
  showTrackLayout = false,
  currentTime, 
  isEditing, 
  editingTarget,
  mapOffset, 
  focusKey, 
  highlightRange, 
  laps = [],
  lapsByColor = false,
  selectedLapNumber = null,
  lineWidth = 4,
  refLineWidth = 3,
  refLineOpacity = 0.9,
  refLineStyle = 'dashed',
  refLineColor = '#ffffff',
  onCenterDrag,
  onApexDrag,
  onTurnGateDrag
}: Omit<TrackMapProps, 'onMapClick'>) => {
  const map = useMap();
  const [trajectoryLine, setTrajectoryLine] = useState<google.maps.Polyline | null>(null);
  const [highlightLine, setHighlightLine] = useState<google.maps.Polyline | null>(null);
  const [lapPolylines, setLapPolylines] = useState<google.maps.Polyline[]>([]);
  const [refLinePoly, setRefLinePoly] = useState<google.maps.Polyline | null>(null);
  const [overlays, setOverlays] = useState<(google.maps.Polyline | google.maps.Marker)[]>([]);
  const [marker, setMarker] = useState<google.maps.Marker | null>(null);
  const lastFocusKeyRef = useRef<string | number | undefined>(undefined);

  const offsetLat = mapOffset?.lat || 0;
  const offsetLng = mapOffset?.lng || 0;

  useEffect(() => {
    if (!map) return;
    const handleResize = () => {
      google.maps.event.trigger(map, 'resize');
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [map]);

  // Fit bounds strictly when focusKey, activeTab, selectedTurnId, selectedSectorNumber, or points change.
  // While actively editing a track (placing/dragging S/F or turn gates/apex), never re-fit just because
  // `points` re-computed from processLaps() — only re-fit if focusKey explicitly changed.
  useEffect(() => {
    if (!map) return;

    if (isEditing && lastFocusKeyRef.current === focusKey) {
      return;
    }
    lastFocusKeyRef.current = focusKey;

    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;

    if (activeTab === 'turns' && selectedTurnId) {
      const turn = turns.find(t => t.id === selectedTurnId);
      if (turn && (isEditing || turn.enabled !== false) && turn.entryGate && turn.exitGate) {
        const bounds = new google.maps.LatLngBounds();
        const eGeom = generateGateLine(turn.entryGate.centerLngLat, turn.entryGate.bearing, turn.entryGate.widthMeters);
        eGeom.geometry.coordinates.forEach(c => bounds.extend({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));

        const xGeom = generateGateLine(turn.exitGate.centerLngLat, turn.exitGate.bearing, turn.exitGate.widthMeters);
        xGeom.geometry.coordinates.forEach(c => bounds.extend({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));

        if (turn.apex && turn.apex.centerLngLat) {
          bounds.extend({ lat: turn.apex.centerLngLat[1] + offsetLat, lng: turn.apex.centerLngLat[0] + offsetLng });
        }

        const turnPadding = isMobile ? { top: 25, right: 10, bottom: 10, left: 10 } : 20;
        google.maps.event.trigger(map, 'resize');
        map.fitBounds(bounds, turnPadding);

        const timer = setTimeout(() => {
          if (map) {
            google.maps.event.trigger(map, 'resize');
            map.fitBounds(bounds, turnPadding);
            const z = map.getZoom();
            // Maximize available zoom on the turn so view is close and crisp
            if (z !== undefined && z < 20) {
              map.setZoom(Math.min(z + 1, 20));
            }
            map.setCenter(bounds.getCenter());
          }
        }, 50);
        return () => clearTimeout(timer);
      }
    }

    if (activeTab === 'sectors' && selectedSectorNumber) {
      const secIdx = selectedSectorNumber - 1;
      const getGateForSector = (idx: number): { centerLngLat: [number, number]; bearing: number; widthMeters?: number } | null => {
        if (idx === -1 || idx === sectors.length) {
          return gateDef ? { centerLngLat: gateDef.line.geometry.coordinates[0] as [number, number], bearing: gateDef.bearing, widthMeters: gateDef.widthMeters || 20 } : null;
        }
        const s = sectors[idx];
        if (!s) return null;
        const turn = turns.find(t => t.id === s.turnId);
        if (!turn) return null;
        return s.boundary === 'entry' ? turn.entryGate : turn.exitGate;
      };

      const startG = getGateForSector(secIdx - 1);
      const endG = getGateForSector(secIdx);

      if (startG && endG) {
        const bounds = new google.maps.LatLngBounds();
        const sGeom = generateGateLine(startG.centerLngLat, startG.bearing, startG.widthMeters);
        sGeom.geometry.coordinates.forEach(c => bounds.extend({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));
        const eGeom = generateGateLine(endG.centerLngLat, endG.bearing, endG.widthMeters);
        eGeom.geometry.coordinates.forEach(c => bounds.extend({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));

        const midPt = turf.midpoint(turf.point(startG.centerLngLat), turf.point(endG.centerLngLat));
        const maxDist = turf.distance(turf.point(startG.centerLngLat), turf.point(endG.centerLngLat), { units: 'meters' }) * 0.75 + 50;

        points.forEach(p => {
          const d = turf.distance(midPt, turf.point([p.lng, p.lat]), { units: 'meters' });
          if (d <= maxDist) {
            bounds.extend({ lat: p.lat + offsetLat, lng: p.lng + offsetLng });
          }
        });

        const sectorPadding = isMobile ? { top: 65, right: 20, bottom: 20, left: 20 } : 60;
        google.maps.event.trigger(map, 'resize');
        map.fitBounds(bounds, sectorPadding);
        const timer = setTimeout(() => {
          if (map) {
            google.maps.event.trigger(map, 'resize');
            map.fitBounds(bounds, sectorPadding);
          }
        }, 50);
        return () => clearTimeout(timer);
      }
    }

    if (points.length > 0) {
      // If a track gate is defined far from the loaded session (> 5 km, e.g. editing/creating a different circuit),
      // center on the track definition rather than snapping back to the unrelated session trajectory.
      if (gateDef) {
        const gatePt = turf.point(gateDef.line.geometry.coordinates[0] as [number, number]);
        const sessionPt = turf.point([points[0].lng, points[0].lat]);
        const distKm = turf.distance(gatePt, sessionPt, { units: 'kilometers' });
        if (distKm > 5) {
          if (turns.length > 0) {
            const bounds = new google.maps.LatLngBounds();
            gateDef.line.geometry.coordinates.forEach(c => bounds.extend({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));
            turns.forEach(t => {
              if (t.entryGate?.centerLngLat) bounds.extend({ lat: t.entryGate.centerLngLat[1] + offsetLat, lng: t.entryGate.centerLngLat[0] + offsetLng });
              if (t.exitGate?.centerLngLat) bounds.extend({ lat: t.exitGate.centerLngLat[1] + offsetLat, lng: t.exitGate.centerLngLat[0] + offsetLng });
              if (t.apex?.centerLngLat) bounds.extend({ lat: t.apex.centerLngLat[1] + offsetLat, lng: t.apex.centerLngLat[0] + offsetLng });
            });
            const trackPadding = isMobile ? { top: 65, right: 20, bottom: 20, left: 20 } : 60;
            google.maps.event.trigger(map, 'resize');
            map.fitBounds(bounds, trackPadding);
          } else {
            const c = gateDef.line.geometry.coordinates[0];
            google.maps.event.trigger(map, 'resize');
            map.setCenter({ lat: c[1] + offsetLat, lng: c[0] + offsetLng });
            map.setZoom(16);
          }
          return;
        }
      }

      const bounds = new google.maps.LatLngBounds();
      points.forEach(p => bounds.extend({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
      const lapPadding = isMobile ? { top: 65, right: 20, bottom: 20, left: 20 } : 40;
      google.maps.event.trigger(map, 'resize');
      map.fitBounds(bounds, lapPadding);
      const timer = setTimeout(() => {
        if (map) {
          google.maps.event.trigger(map, 'resize');
          map.fitBounds(bounds, lapPadding);
        }
      }, 50);
      return () => clearTimeout(timer);
    } else if (gateDef) {
      const c = gateDef.line.geometry.coordinates[0];
      google.maps.event.trigger(map, 'resize');
      map.setCenter({ lat: c[1] + offsetLat, lng: c[0] + offsetLng });
      map.setZoom(16);
    }
  }, [map, focusKey, activeTab, selectedTurnId, selectedSectorNumber, points, isEditing]);

  // Draw the main trajectory (with optional per-lap colorization)
  useEffect(() => {
    if (!map) return;
    if (trajectoryLine) trajectoryLine.setMap(null);
    if (highlightLine) highlightLine.setMap(null);
    lapPolylines.forEach(p => p.setMap(null));

    const path = points.map(p => ({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
    if (path.length === 0) return;
    
    const selectedLapObj = selectedLapNumber !== null ? laps.find(l => l.lapNumber === selectedLapNumber) : null;

    if (highlightRange && highlightRange[0] >= 0 && highlightRange[1] < path.length) {
      // Faded base line
      const baseLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor: '#a3a3a3', strokeOpacity: 0.3, strokeWeight: Math.max(1, lineWidth - 2), map, clickable: false
      });
      setTrajectoryLine(baseLine);

      // Highlighted section (uses lap color if lap is isolated, else bright red)
      const activeColor = (lapsByColor && selectedLapNumber !== null) ? getLapColor(selectedLapNumber, selectedLapObj?.lapType) : '#ef4444';
      const highlightedPath = path.slice(highlightRange[0], highlightRange[1] + 1);
      const hLine = new google.maps.Polyline({
        path: highlightedPath, geodesic: true, strokeColor: activeColor, strokeOpacity: 1.0, strokeWeight: lineWidth, map, clickable: false
      });
      setHighlightLine(hLine);
      
      return () => {
        baseLine.setMap(null);
        hLine.setMap(null);
      };
    } else if (lapsByColor && selectedLapNumber === null && laps && laps.length > 0) {
      // MULTI-LAP COLORIZATION: Each lap drawn in its unique distinct color
      const createdPolylines: google.maps.Polyline[] = [];

      // Faint neutral base line for the entire session trajectory
      const baseLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor: '#525252', strokeOpacity: 0.35, strokeWeight: Math.max(1, lineWidth - 2), map, clickable: false
      });
      createdPolylines.push(baseLine);

      // Overlay each detected lap with its distinct color
      laps.forEach(lap => {
        const lapPath = lap.points.map(p => ({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
        if (lapPath.length > 1) {
          const poly = new google.maps.Polyline({
            path: lapPath,
            geodesic: true,
            strokeColor: getLapColor(lap.lapNumber, lap.lapType),
            strokeOpacity: 0.9,
            strokeWeight: lineWidth,
            map,
            clickable: false
          });
          createdPolylines.push(poly);
        }
      });

      setLapPolylines(createdPolylines);

      return () => {
        createdPolylines.forEach(p => p.setMap(null));
      };
    } else {
      // Single lap view or standard single-color mode
      const strokeColor = (lapsByColor && selectedLapNumber !== null) ? getLapColor(selectedLapNumber, selectedLapObj?.lapType) : '#ef4444';
      const newLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor, strokeOpacity: 0.85, strokeWeight: lineWidth, map, clickable: false
      });
      setTrajectoryLine(newLine);

      return () => newLine.setMap(null);
    }
  }, [map, points, offsetLat, offsetLng, highlightRange, lapsByColor, laps, selectedLapNumber, lineWidth]);

  // Draw Reference Line (if present)
  useEffect(() => {
    if (!map) return;
    if (refLinePoly) refLinePoly.setMap(null);

    if (referenceLine && referenceLine.points && referenceLine.points.length > 1) {
      const refPath = referenceLine.points.map(p => ({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
      const isDashed = refLineStyle === 'dashed';
      const color = refLineColor || '#ffffff';
      const opacity = typeof refLineOpacity === 'number' ? refLineOpacity : 0.9;
      const weight = refLineWidth || 3;

      const poly = new google.maps.Polyline({
        path: refPath,
        geodesic: true,
        strokeColor: isDashed ? 'transparent' : color,
        strokeOpacity: isDashed ? 0 : opacity,
        strokeWeight: weight,
        map,
        clickable: false,
        icons: isDashed ? [{
          icon: {
            path: 'M 0,-1 0,1',
            strokeColor: color,
            strokeOpacity: opacity,
            scale: weight
          },
          offset: '0',
          repeat: `${Math.max(12, weight * 4)}px`
        }] : undefined
      });
      setRefLinePoly(poly);

      return () => poly.setMap(null);
    }
  }, [map, referenceLine, offsetLat, offsetLng, refLineWidth, refLineOpacity, refLineStyle, refLineColor]);

  // Draw Start/Finish, Sectors, and Turns
  useEffect(() => {
    if (!map) return;
    overlays.forEach(o => o.setMap(null));
    const newItems: (google.maps.Polyline | google.maps.Marker)[] = [];

    const drawGate = (centerLngLat: [number, number], bearing: number, widthMeters: number, color: string, labelText?: string, isDraggable?: boolean, onDragEnd?: (lat: number, lng: number) => void) => {
      const gateLineGeom = generateGateLine(centerLngLat, bearing, widthMeters);
      const coords = gateLineGeom.geometry.coordinates;
      const path = coords.map(c => ({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));

      const poly = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: color,
        strokeOpacity: 1.0,
        strokeWeight: 5,
        map,
        clickable: false
      });
      newItems.push(poly);

      // Directional arrow
      const centerPos = turf.midpoint(turf.point(coords[0]), turf.point(coords[1]));
      const arrowDest = turf.destination(centerPos, 12, bearing, { units: 'meters' });
      const arrowLine = new google.maps.Polyline({
        path: [
          { lat: centerPos.geometry.coordinates[1] + offsetLat, lng: centerPos.geometry.coordinates[0] + offsetLng },
          { lat: arrowDest.geometry.coordinates[1] + offsetLat, lng: arrowDest.geometry.coordinates[0] + offsetLng }
        ],
        geodesic: true,
        strokeColor: color,
        strokeOpacity: 1.0,
        strokeWeight: 2,
        map,
        clickable: false,
        icons: [{ icon: { path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW, strokeColor: color, fillColor: color, fillOpacity: 1, scale: 2.5 }, offset: '100%' }]
      });
      newItems.push(arrowLine);

      // Marker badge / handle
      const markerPos = { lat: centerPos.geometry.coordinates[1] + offsetLat, lng: centerPos.geometry.coordinates[0] + offsetLng };
      const m = new google.maps.Marker({
        position: markerPos,
        map,
        draggable: !!isDraggable,
        title: labelText || 'Gate',
        label: labelText ? { text: labelText, color: '#ffffff', fontSize: '11px', fontWeight: 'bold' } : undefined,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: labelText ? 14 : 7,
          fillColor: color,
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2,
        },
        zIndex: 500
      });

      if (isDraggable && onDragEnd) {
        m.addListener('dragend', (e: google.maps.MapMouseEvent) => {
          if (e.latLng) onDragEnd(e.latLng.lat() - offsetLat, e.latLng.lng() - offsetLng);
        });
      }
      newItems.push(m);
    };

    // 1. Start/Finish Gate (Always shown)
    if (gateDef) {
      const center = turf.midpoint(turf.point(gateDef.line.geometry.coordinates[0]), turf.point(gateDef.line.geometry.coordinates[1]));
      const isSFActive = isEditing && (!editingTarget || editingTarget.type === 'startFinish');
      const sfWidth = gateDef.widthMeters || turf.distance(turf.point(gateDef.line.geometry.coordinates[0]), turf.point(gateDef.line.geometry.coordinates[1]), { units: 'meters' });
      drawGate(
        center.geometry.coordinates as [number, number],
        gateDef.bearing,
        sfWidth,
        '#10b981',
        'S/F',
        isSFActive,
        (lat, lng) => onCenterDrag && onCenterDrag(lat, lng)
      );
    }

    // 2. Sectors & Turns (Shown when showTrackLayout is true or in editing mode)
    if (showTrackLayout || isEditing) {
      // 2a. Sectors (Split Gates marked by defined turn entry/exit gates)
      sectors.forEach((sec, idx) => {
        const turn = turns.find(t => t.id === sec.turnId);
        if (!turn) return;
        const gate = sec.boundary === 'entry' ? turn.entryGate : turn.exitGate;
        if (!gate) return;

        drawGate(
          gate.centerLngLat,
          gate.bearing,
          gate.widthMeters,
          '#f59e0b',
          `S${idx + 1}`
        );
      });

      // 2b. Turns (Entry, Exit, Apex)
      turns.forEach(turn => {
        if (!isEditing && turn.enabled === false) return;
        const isTurnDisabled = turn.enabled === false;
        const isTurnSelected = selectedTurnId === turn.id;
        const isTurnEditing = isEditing && editingTarget?.type === 'turn' && editingTarget.turnId === turn.id;

        const entryColor = isTurnDisabled ? '#64748b' : '#06b6d4';
        const exitColor = isTurnDisabled ? '#64748b' : '#f97316';
        const apexColor = isTurnDisabled ? '#475569' : (isTurnSelected ? '#ec4899' : '#a855f7');
        const offSuffix = isTurnDisabled ? ' (off)' : '';

        // Entry Gate (Cyan or gray if disabled)
        if (turn.entryGate) {
          const isEntryDraggable = isTurnEditing && (!editingTarget.element || editingTarget.element === 'entry');
          drawGate(
            turn.entryGate.centerLngLat,
            turn.entryGate.bearing,
            turn.entryGate.widthMeters,
            entryColor,
            `T${turn.turnNumber} In${offSuffix}`,
            isEntryDraggable,
            (lat, lng) => onTurnGateDrag && onTurnGateDrag(turn.id, 'entry', lat, lng)
          );
        }

        // Exit Gate (Orange or gray if disabled)
        if (turn.exitGate) {
          const isExitDraggable = isTurnEditing && (!editingTarget.element || editingTarget.element === 'exit');
          drawGate(
            turn.exitGate.centerLngLat,
            turn.exitGate.bearing,
            turn.exitGate.widthMeters,
            exitColor,
            `T${turn.turnNumber} Out${offSuffix}`,
            isExitDraggable,
            (lat, lng) => onTurnGateDrag && onTurnGateDrag(turn.id, 'exit', lat, lng)
          );
        }

        // Apex Target Marker (Magenta / Purple)
        if (turn.apex && turn.apex.centerLngLat) {
          const apexPos = {
            lat: turn.apex.centerLngLat[1] + offsetLat,
            lng: turn.apex.centerLngLat[0] + offsetLng
          };

          const isApexDraggable = isTurnEditing && (!editingTarget.element || editingTarget.element === 'apex');

          const apexMarker = new google.maps.Marker({
            position: apexPos,
            map,
            draggable: isApexDraggable,
            title: `T${turn.turnNumber} Apex (${turn.name})${offSuffix}`,
            label: {
              text: `T${turn.turnNumber}${isTurnDisabled ? ' (off)' : ''}`,
              color: '#ffffff',
              fontSize: '11px',
              fontWeight: 'bold'
            },
            icon: {
              path: google.maps.SymbolPath.CIRCLE,
              scale: isTurnSelected ? 15 : 12,
              fillColor: apexColor,
              fillOpacity: isTurnDisabled ? 0.6 : 1,
              strokeColor: isTurnDisabled ? '#94a3b8' : '#ffffff',
              strokeWeight: isTurnSelected ? 3 : 2,
            },
            zIndex: 600
          });

          if (isApexDraggable && onApexDrag) {
            apexMarker.addListener('dragend', (e: google.maps.MapMouseEvent) => {
              if (e.latLng) onApexDrag(turn.id, e.latLng.lat() - offsetLat, e.latLng.lng() - offsetLng);
            });
          }
          newItems.push(apexMarker);
        }
      });
    }

    setOverlays(newItems);

    return () => {
      newItems.forEach(o => o.setMap(null));
    };
  }, [map, gateDef, sectors, turns, referenceLine, selectedTurnId, showTrackLayout, isEditing, editingTarget, onCenterDrag, onApexDrag, onTurnGateDrag, offsetLat, offsetLng]);

  // Sync dot for live cursor scrub
  useEffect(() => {
    if (!map || !currentTime || points.length === 0) return;
    
    const currentPoint = points.reduce((prev, curr) => 
      Math.abs(curr.time.getTime() - currentTime.getTime()) < Math.abs(prev.time.getTime() - currentTime.getTime()) ? curr : prev
    );

    if (!marker) {
      const newMarker = new google.maps.Marker({
        position: { lat: currentPoint.lat + offsetLat, lng: currentPoint.lng + offsetLng },
        map,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 6,
          fillColor: '#ffffff',
          fillOpacity: 1,
          strokeColor: '#000000',
          strokeWeight: 2,
        },
        zIndex: 1000
      });
      setMarker(newMarker);
    } else {
      marker.setPosition({ lat: currentPoint.lat + offsetLat, lng: currentPoint.lng + offsetLng });
    }
  }, [map, currentTime, points, marker, offsetLat, offsetLng]);

  return null;
};

export default function TrackMap({ 
  points, 
  gateDef, 
  sectors, 
  turns, 
  referenceLine, 
  selectedTurnId,
  selectedSectorNumber,
  activeTab,
  showTrackLayout,
  currentTime, 
  isEditing, 
  editingTarget,
  mapOffset, 
  focusKey, 
  highlightRange, 
  laps,
  lapsByColor,
  selectedLapNumber,
  lineWidth,
  refLineWidth,
  refLineOpacity,
  refLineStyle,
  refLineColor,
  onMapClick, 
  onCenterDrag,
  onApexDrag,
  onTurnGateDrag
}: TrackMapProps) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';

  return (
    <div className="w-full h-full bg-neutral-800">
      <APIProvider apiKey={apiKey}>
        <GoogleMap 
          defaultCenter={{ lat: 0, lng: 0 }} 
          defaultZoom={3}
          mapId="r9-telemetry-map"
          mapTypeId="satellite"
          disableDefaultUI={true}
          onClick={(e) => {
            if (e.detail.latLng) {
              const offsetLat = mapOffset?.lat || 0;
              const offsetLng = mapOffset?.lng || 0;
              onMapClick(e.detail.latLng.lat - offsetLat, e.detail.latLng.lng - offsetLng);
            }
          }}
        >
          <MapOverlays 
            points={points} 
            gateDef={gateDef} 
            sectors={sectors} 
            turns={turns} 
            referenceLine={referenceLine}
            selectedTurnId={selectedTurnId}
            selectedSectorNumber={selectedSectorNumber}
            activeTab={activeTab}
            showTrackLayout={showTrackLayout}
            currentTime={currentTime} 
            isEditing={isEditing} 
            editingTarget={editingTarget}
            mapOffset={mapOffset} 
            focusKey={focusKey} 
            highlightRange={highlightRange} 
            laps={laps}
            lapsByColor={lapsByColor}
            selectedLapNumber={selectedLapNumber}
            lineWidth={lineWidth}
            refLineWidth={refLineWidth}
            refLineOpacity={refLineOpacity}
            refLineStyle={refLineStyle}
            refLineColor={refLineColor}
            onCenterDrag={onCenterDrag}
            onApexDrag={onApexDrag}
            onTurnGateDrag={onTurnGateDrag}
          />
        </GoogleMap>
      </APIProvider>
    </div>
  );
}
