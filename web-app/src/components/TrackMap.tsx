/// <reference types="@types/google.maps" />
import { useEffect, useState } from 'react';
import { APIProvider, Map as GoogleMap, useMap } from '@vis.gl/react-google-maps';
import type { TrackPoint } from '../utils/telemetryParser';
import type { GateDef } from '../utils/lapTimer';
import * as turf from '@turf/turf';

interface TrackMapProps {
  points: TrackPoint[];
  gateDef: GateDef | null;
  sectors?: GateDef[];
  currentTime: Date | null;
  isEditing?: boolean;
  mapOffset?: { lat: number; lng: number };
  focusKey?: string | number; // Change this to force a map re-center
  highlightRange?: [number, number] | null;
  onMapClick: (lat: number, lng: number) => void;
  onCenterDrag?: (lat: number, lng: number) => void;
}

// A helper component to access the map instance and draw Polylines
const MapOverlays = ({ points, gateDef, sectors, currentTime, isEditing, mapOffset, focusKey, highlightRange, onCenterDrag }: Omit<TrackMapProps, 'onMapClick'>) => {
  const map = useMap();
  const [trajectoryLine, setTrajectoryLine] = useState<google.maps.Polyline | null>(null);
  const [gateLines, setGateLines] = useState<google.maps.Polyline[]>([]);
  const [editorMarker, setEditorMarker] = useState<google.maps.Marker | null>(null);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, focusKey]); // Intentionally omitting offsetLat/Lng and gateDef to prevent jumping during edits

  const [highlightLine, setHighlightLine] = useState<google.maps.Polyline | null>(null);

  // Draw the main trajectory
  useEffect(() => {
    if (!map) return;
    if (trajectoryLine) trajectoryLine.setMap(null);
    if (highlightLine) highlightLine.setMap(null);

    const path = points.map(p => ({ lat: p.lat + offsetLat, lng: p.lng + offsetLng }));
    
    if (highlightRange && highlightRange[0] >= 0 && highlightRange[1] < path.length) {
      // Draw faded base line
      const baseLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor: '#a3a3a3', strokeOpacity: 0.3, strokeWeight: 2, map, clickable: false
      });
      setTrajectoryLine(baseLine);

      // Draw highlighted line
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
      // Normal single line
      const newLine = new google.maps.Polyline({
        path, geodesic: true, strokeColor: '#ef4444', strokeOpacity: 0.8, strokeWeight: 4, map, clickable: false
      });
      setTrajectoryLine(newLine);

      return () => newLine.setMap(null);
    }
  }, [map, points, offsetLat, offsetLng, highlightRange]);

  // Draw Gates and Sectors
  useEffect(() => {
    if (!map) return;
    gateLines.forEach(l => l.setMap(null));
    if (editorMarker) editorMarker.setMap(null);
    const newLines: google.maps.Polyline[] = [];
    let newEditorMarker: google.maps.Marker | null = null;

    const drawGate = (def: GateDef, color: string, isStartFinish: boolean) => {
      const path = def.line.geometry.coordinates.map(c => ({ lat: c[1] + offsetLat, lng: c[0] + offsetLng }));
      newLines.push(new google.maps.Polyline({
        path, geodesic: true, strokeColor: color, strokeOpacity: 1.0, strokeWeight: 6, map, clickable: false
      }));

      // Directional arrow
      const centerPos = turf.midpoint(turf.point(def.line.geometry.coordinates[0]), turf.point(def.line.geometry.coordinates[1]));
      const arrowDest = turf.destination(centerPos, 15, def.bearing, { units: 'meters' });
      newLines.push(new google.maps.Polyline({
        path: [
          { lat: centerPos.geometry.coordinates[1] + offsetLat, lng: centerPos.geometry.coordinates[0] + offsetLng },
          { lat: arrowDest.geometry.coordinates[1] + offsetLat, lng: arrowDest.geometry.coordinates[0] + offsetLng }
        ],
        geodesic: true, strokeColor: color, strokeOpacity: 1.0, strokeWeight: 3, map, clickable: false,
        icons: [{ icon: { path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW, strokeColor: color, fillColor: color, fillOpacity: 1, scale: 3 }, offset: '100%' }]
      }));

      // Draggable handle
      if (isEditing && isStartFinish && onCenterDrag) {
         newEditorMarker = new google.maps.Marker({
            position: { lat: centerPos.geometry.coordinates[1] + offsetLat, lng: centerPos.geometry.coordinates[0] + offsetLng },
            map,
            draggable: true,
            title: 'Drag to move Start/Finish line',
            icon: {
               path: google.maps.SymbolPath.CIRCLE,
               scale: 8,
               fillColor: '#10b981',
               fillOpacity: 1,
               strokeColor: '#ffffff',
               strokeWeight: 2,
            },
            zIndex: 1000
         });
         newEditorMarker.addListener('dragend', (e: google.maps.MapMouseEvent) => {
            if (e.latLng) onCenterDrag(e.latLng.lat() - offsetLat, e.latLng.lng() - offsetLng);
         });
      }
    };

    if (gateDef) drawGate(gateDef, '#10b981', true); 
    if (sectors) sectors.forEach(s => drawGate(s, '#f59e0b', false));

    setGateLines(newLines);
    if (newEditorMarker) setEditorMarker(newEditorMarker);

    return () => {
      newLines.forEach(l => l.setMap(null));
      if (newEditorMarker) newEditorMarker.setMap(null);
    };
  }, [map, gateDef, sectors, isEditing, onCenterDrag, offsetLat, offsetLng]);

  // Draw the moving sync dot
  useEffect(() => {
    if (!map || !currentTime || points.length === 0) return;
    
    // Find the closest point in time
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
        }
      });
      setMarker(newMarker);
    } else {
      marker.setPosition({ lat: currentPoint.lat + offsetLat, lng: currentPoint.lng + offsetLng });
    }
  }, [map, currentTime, points, marker, offsetLat, offsetLng]);

  return null;
};

export default function TrackMap({ points, gateDef, sectors, currentTime, isEditing, mapOffset, focusKey, highlightRange, onMapClick, onCenterDrag }: TrackMapProps) {
  // Read API Key from Vite env (or hardcode/fallback for now to allow map to load in dev mode without key, it will just show "For development purposes only")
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
            currentTime={currentTime} 
            isEditing={isEditing}
            mapOffset={mapOffset}
            focusKey={focusKey}
            highlightRange={highlightRange}
            onCenterDrag={onCenterDrag}
          />
        </GoogleMap>
      </APIProvider>
    </div>
  );
}
