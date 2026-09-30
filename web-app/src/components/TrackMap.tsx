/// <reference types="@types/google.maps" />
import { useEffect, useState } from 'react';
import { APIProvider, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';
import type { TrackPoint } from '../utils/telemetryParser';
import type { GateDef } from '../utils/lapTimer';
import { generateGateLine } from '../utils/lapTimer';
import type { TrackSector, TrackTurn, ReferenceLine } from '../utils/trackManager';
import * as turf from '@turf/turf';

interface TrackMapProps {
  points: TrackPoint[];
  gateDef: GateDef | null;
  sectors?: TrackSector[];
  turns?: TrackTurn[];
  referenceLine?: ReferenceLine | null;
  selectedTurnId?: string | null;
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
  showTrackLayout = false,
  currentTime, 
  isEditing, 
  editingTarget,
  mapOffset, 
  focusKey, 
  highlightRange, 
  onCenterDrag,
  onApexDrag,
  onTurnGateDrag
}: Omit<TrackMapProps, 'onMapClick'>) => {
  const map = useMap();
  const [trajectoryLine, setTrajectoryLine] = useState<google.maps.Polyline | null>(null);
  const [highlightLine, setHighlightLine] = useState<google.maps.Polyline | null>(null);
  const [refLinePoly, setRefLinePoly] = useState<google.maps.Polyline | null>(null);
  const [overlays, setOverlays] = useState<(google.maps.Polyline | google.maps.Marker)[]>([]);
  const [marker, setMarker] = useState<google.maps.Marker | null>(null);

  const offsetLat = mapOffset?.lat || 0;
  const offsetLng = mapOffset?.lng || 0;

  // Fit bounds when points or focusKey changes
  useEffect(() => {
    if (!map) return;
    if (points.length > 0) {
      const bounds = new google.maps.LatLngBounds();
      points.forEach(p => bounds.extend({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
      map.fitBounds(bounds);
    } else if (gateDef) {
      const c = gateDef.line.geometry.coordinates[0];
      map.setCenter({ lat: c[1] + offsetLat, lng: c[0] + offsetLng });
      map.setZoom(16);
    }
  }, [map, focusKey]);

  // Draw the main trajectory
  useEffect(() => {
    if (!map) return;
    if (trajectoryLine) trajectoryLine.setMap(null);
    if (highlightLine) highlightLine.setMap(null);

    const path = points.map(p => ({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
    
    if (highlightRange && highlightRange[0] >= 0 && highlightRange[1] < path.length) {
      // Faded base line
      const baseLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor: '#a3a3a3', strokeOpacity: 0.3, strokeWeight: 2, map, clickable: false
      });
      setTrajectoryLine(baseLine);

      // Highlighted section
      const highlightedPath = path.slice(highlightRange[0], highlightRange[1] + 1);
      const hLine = new google.maps.Polyline({
        path: highlightedPath, geodesic: true, strokeColor: '#ef4444', strokeOpacity: 1.0, strokeWeight: 5, map, clickable: false
      });
      setHighlightLine(hLine);
      
      return () => {
        baseLine.setMap(null);
        hLine.setMap(null);
      };
    } else {
      const newLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor: '#ef4444', strokeOpacity: 0.8, strokeWeight: 4, map, clickable: false
      });
      setTrajectoryLine(newLine);

      return () => newLine.setMap(null);
    }
  }, [map, points, offsetLat, offsetLng, highlightRange]);

  // Draw Reference Line (if present)
  useEffect(() => {
    if (!map) return;
    if (refLinePoly) refLinePoly.setMap(null);

    if (referenceLine && referenceLine.points && referenceLine.points.length > 1) {
      const refPath = referenceLine.points.map(p => ({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
      const poly = new google.maps.Polyline({
        path: refPath,
        geodesic: true,
        strokeColor: '#38bdf8', // Cyan / Sky blue
        strokeOpacity: 0.9,
        strokeWeight: 3,
        map,
        clickable: false,
        icons: [{
          icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, scale: 3 },
          offset: '0',
          repeat: '15px'
        }]
      });
      setRefLinePoly(poly);

      return () => poly.setMap(null);
    }
  }, [map, referenceLine, offsetLat, offsetLng]);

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
        const isTurnSelected = selectedTurnId === turn.id;
        const isTurnEditing = isEditing && editingTarget?.type === 'turn' && editingTarget.turnId === turn.id;

        // Entry Gate (Cyan)
        if (turn.entryGate) {
          const isEntryDraggable = isTurnEditing && (!editingTarget.element || editingTarget.element === 'entry');
          drawGate(
            turn.entryGate.centerLngLat,
            turn.entryGate.bearing,
            turn.entryGate.widthMeters,
            '#06b6d4',
            `T${turn.turnNumber} In`,
            isEntryDraggable,
            (lat, lng) => onTurnGateDrag && onTurnGateDrag(turn.id, 'entry', lat, lng)
          );
        }

        // Exit Gate (Orange)
        if (turn.exitGate) {
          const isExitDraggable = isTurnEditing && (!editingTarget.element || editingTarget.element === 'exit');
          drawGate(
            turn.exitGate.centerLngLat,
            turn.exitGate.bearing,
            turn.exitGate.widthMeters,
            '#f97316',
            `T${turn.turnNumber} Out`,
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
            title: `T${turn.turnNumber} Apex (${turn.name})`,
            label: {
              text: `T${turn.turnNumber}`,
              color: '#ffffff',
              fontSize: '11px',
              fontWeight: 'bold'
            },
            icon: {
              path: google.maps.SymbolPath.CIRCLE,
              scale: isTurnSelected ? 15 : 12,
              fillColor: isTurnSelected ? '#ec4899' : '#a855f7',
              fillOpacity: 1,
              strokeColor: '#ffffff',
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
  showTrackLayout,
  currentTime, 
  isEditing, 
  editingTarget,
  mapOffset, 
  focusKey, 
  highlightRange, 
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
            showTrackLayout={showTrackLayout}
            currentTime={currentTime} 
            isEditing={isEditing} 
            editingTarget={editingTarget}
            mapOffset={mapOffset} 
            focusKey={focusKey} 
            highlightRange={highlightRange} 
            onCenterDrag={onCenterDrag}
            onApexDrag={onApexDrag}
            onTurnGateDrag={onTurnGateDrag}
          />
        </GoogleMap>
      </APIProvider>
    </div>
  );
}
