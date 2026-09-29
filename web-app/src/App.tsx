import { useState, useRef } from 'react';
import { Upload, Timer, Edit2, X, AlertTriangle } from 'lucide-react';
import type { TrackPoint } from './utils/telemetryParser';
import { detectLaps, generateStartFinishGate } from './utils/lapTimer';
import type { Lap, GateDef } from './utils/lapTimer';
import { findNearbyTrack, saveTrack, editTrack } from './utils/trackManager';
import type { SavedTrack } from './utils/trackManager';

import TrackMap from './components/TrackMap';
import TelemetryChart from './components/TelemetryChart';
import TrackEditor from './components/TrackEditor';
import ConfigPanel from './components/ConfigPanel';
import SessionSidebar from './components/SessionSidebar';
import StatisticsTab from './components/StatisticsTab';
import { uploadSession, fetchSessionData, updateSession, deleteSession } from './utils/api';
import type { SessionMeta } from './utils/api';

export default function App() {
  const [trackPoints, setTrackPoints] = useState<TrackPoint[]>([]);
  const [laps, setLaps] = useState<Lap[]>([]);
  const [selectedLap, setSelectedLap] = useState<number | null>(null);
  const [currentTime, setCurrentTime] = useState<Date | null>(null);
  const [activeTrack, setActiveTrack] = useState<SavedTrack | null>(null);
  const [duplicateUpload, setDuplicateUpload] = useState<{ file: File, existing: any } | null>(null);
  
  // Track Editor state
  const [isEditing, setIsEditing] = useState(false);
  const [tempGateCenter, setTempGateCenter] = useState<[number, number] | null>(null);
  const [tempBearing, setTempBearing] = useState<number>(0);
  const [tempWidth, setTempWidth] = useState<number>(40);
  const [tempOffsetLat, setTempOffsetLat] = useState<number>(0);
  const [tempOffsetLng, setTempOffsetLng] = useState<number>(0);

  const [mapFocusKey, setMapFocusKey] = useState<string>('init');

  // Tabs & Navigation
  const [activeTab, setActiveTab] = useState<'telemetry' | 'stats' | 'config'>('telemetry');
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const [zoomWindow, setZoomWindow] = useState<[number, number] | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);

  const processLaps = async (points: TrackPoint[], track: SavedTrack | null, overrideCenter?: [number, number], overrideBearing?: number, overrideWidth?: number, overrideSessionId?: string) => {
    let sfGate: GateDef | null = null;
    let sectors: GateDef[] = [];
    
    if (overrideCenter) {
      sfGate = {
        id: 'temp',
        bearing: overrideBearing ?? 0,
        line: generateStartFinishGate(overrideCenter, overrideBearing ?? 0, overrideWidth ?? 40)
      };
    } else if (track) {
      sfGate = {
        id: track.id,
        bearing: track.bearing,
        line: generateStartFinishGate(track.centerLngLat, track.bearing, track.widthMeters)
      };
      sectors = (track.sectors || []).map(s => ({
        id: s.id,
        bearing: s.bearing,
        line: generateStartFinishGate(s.centerLngLat, s.bearing, s.widthMeters)
      }));
    }
    
    if (sfGate) {
      const detectedLaps = detectLaps(points, sfGate, sectors);
      setLaps(detectedLaps);

      // Update backend with new stats if we have a session ID
      const targetSessionId = overrideSessionId || currentSessionId;
      if (targetSessionId && detectedLaps.length > 0) {
        let bestLapTime = Infinity;
        for (const lap of detectedLaps) {
          if (lap.lapTimeMs > 0 && lap.lapTimeMs < bestLapTime) {
            bestLapTime = lap.lapTimeMs;
          }
        }
        
        if (bestLapTime !== Infinity) {
          try {
            await updateSession(targetSessionId, { 
              best_lap_time: bestLapTime,
              lap_count: detectedLaps.length,
              track_name: track?.name || undefined
            });
            setRefreshTrigger(prev => prev + 1);
          } catch (e) {
            console.error("Failed to update session stats", e);
          }
        }
      }
    } else {
      setLaps([]);
    }
  };

  const loadSessionPoints = async (points: TrackPoint[], sessionId?: string) => {
    setTrackPoints(points);
    setLaps([]);
    setSelectedLap(null);
    setZoomWindow(null);
    setActiveTrack(null);
    setTempGateCenter(null);
    setIsEditing(false);
    setMapFocusKey('file_' + Date.now());

    if (points.length > 0) {
      setCurrentTime(points[0].time);
      
      const startLngLat: [number, number] = [points[0].lng, points[0].lat];
      const nearbyTrack = findNearbyTrack(startLngLat, 5); 
      
      if (nearbyTrack) {
        setActiveTrack(nearbyTrack);
        await processLaps(points, nearbyTrack, undefined, undefined, undefined, sessionId);
        setMapFocusKey('track_' + nearbyTrack.id + '_' + Date.now());
      }
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      let defaultRider = undefined;
      let defaultBike = undefined;
      
      try {
        const configRes = await fetch('/api/config');
        if (configRes.ok) {
           const cfg = await configRes.json();
           defaultRider = cfg.riders.find((r: any) => r.isDefault)?.name;
           defaultBike = cfg.bikes.find((b: any) => b.isDefault)?.name;
        } else {
           throw new Error('API not ready');
        }
      } catch (e) {
        const local = localStorage.getItem('r9_config');
        if (local) {
          const cfg = JSON.parse(local);
          defaultRider = cfg.riders?.find((r: any) => r.isDefault)?.name;
          defaultBike = cfg.bikes?.find((b: any) => b.isDefault)?.name;
        }
      }
      
      const sessionMeta = await uploadSession(file, { rider_name: defaultRider, bike_name: defaultBike });
      
      setCurrentSessionId(sessionMeta.id);
      
      // Fetch and load
      const points = await fetchSessionData(sessionMeta.id);
      await loadSessionPoints(points, sessionMeta.id);
      setRefreshTrigger(prev => prev + 1);
    } catch (err: any) {
      if (err.status === 409) {
        setDuplicateUpload({ file, existing: err.existingSession });
      } else {
        console.error("Failed to parse/upload file", err);
        alert("Failed to process the file. Ensure it is a valid format and the backend is running.");
      }
    }
  };

  const handleSelectSession = async (session: SessionMeta) => {
    try {
      setCurrentSessionId(session.id);
      const points = await fetchSessionData(session.id);
      await loadSessionPoints(points, session.id);
    } catch (err) {
      console.error(err);
      alert("Failed to load session data.");
    }
  };

  const handleMapClick = (lat: number, lng: number) => {
    if (trackPoints.length === 0 || !isEditing) return;
    
    setTempGateCenter([lng, lat]);
    setActiveTrack(null);
    processLaps(trackPoints, null, [lng, lat], tempBearing, tempWidth);
  };

  const handleCenterDrag = (lat: number, lng: number) => {
    if (!isEditing) return;
    setTempGateCenter([lng, lat]);
    processLaps(trackPoints, null, [lng, lat], tempBearing, tempWidth);
  };

  const handleEditorChange = (bearing: number, width: number, offsetLat: number, offsetLng: number) => {
    setTempBearing(bearing);
    setTempWidth(width);
    setTempOffsetLat(offsetLat);
    setTempOffsetLng(offsetLng);
    if (tempGateCenter) {
      processLaps(trackPoints, null, tempGateCenter, bearing, width);
    }
  };

  const handleSaveTrack = () => {
    if (!tempGateCenter) return;
    
    if (activeTrack) {
      const updatedTrack = editTrack({
        ...activeTrack,
        centerLngLat: tempGateCenter,
        bearing: tempBearing,
        widthMeters: tempWidth,
        mapOffset: { lat: tempOffsetLat, lng: tempOffsetLng }
      });
      setActiveTrack(updatedTrack);
      setIsEditing(false);
      setTempGateCenter(null);
      processLaps(trackPoints, updatedTrack);
      setMapFocusKey('track_' + updatedTrack.id + '_' + Date.now());
      alert("Track updated successfully!");
    } else {
      const name = prompt("Enter a name for this track (e.g., Siglap Circuit):");
      if (name) {
        const newTrack = saveTrack({
          name,
          centerLngLat: tempGateCenter,
          bearing: tempBearing,
          widthMeters: tempWidth,
          sectors: [],
          mapOffset: { lat: tempOffsetLat, lng: tempOffsetLng }
        });
        setActiveTrack(newTrack);
        setIsEditing(false);
        setTempGateCenter(null);
        processLaps(trackPoints, newTrack);
        setMapFocusKey('track_' + newTrack.id + '_' + Date.now());
        alert("Track saved! It will auto-load next time you upload a session near this location.");
      }
    }
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setTempGateCenter(null);
    if (activeTrack) {
      processLaps(trackPoints, activeTrack);
    } else {
      processLaps(trackPoints, null);
    }
  };

  const enterEditMode = () => {
    setIsEditing(true);
    if (activeTrack) {
      setTempGateCenter(activeTrack.centerLngLat);
      setTempBearing(activeTrack.bearing);
      setTempWidth(activeTrack.widthMeters);
      setTempOffsetLat(activeTrack.mapOffset?.lat || 0);
      setTempOffsetLng(activeTrack.mapOffset?.lng || 0);
      processLaps(trackPoints, null, activeTrack.centerLngLat, activeTrack.bearing, activeTrack.widthMeters);
    } else {
      const midPoint = trackPoints[Math.floor(trackPoints.length / 2)];
      setTempGateCenter([midPoint.lng, midPoint.lat]);
      setTempBearing(0);
      setTempWidth(40);
      setTempOffsetLat(0);
      setTempOffsetLng(0);
      processLaps(trackPoints, null, [midPoint.lng, midPoint.lat], 0, 40);
    }
  };

  const activeGateDef: GateDef | null = tempGateCenter ? {
    id: 'temp',
    bearing: tempBearing,
    line: generateStartFinishGate(tempGateCenter, tempBearing, tempWidth)
  } : (activeTrack ? {
    id: activeTrack.id,
    bearing: activeTrack.bearing,
    line: generateStartFinishGate(activeTrack.centerLngLat, activeTrack.bearing, activeTrack.widthMeters)
  } : null);

  const activeSectors: GateDef[] = (activeTrack?.sectors || []).map(s => ({
    id: s.id,
    bearing: s.bearing,
    line: generateStartFinishGate(s.centerLngLat, s.bearing, s.widthMeters)
  }));

  const visiblePoints = selectedLap !== null 
    ? laps.find(l => l.lapNumber === selectedLap)?.points || []
    : trackPoints;

  const activeMapOffset = isEditing ? { lat: tempOffsetLat, lng: tempOffsetLng } : (activeTrack?.mapOffset || { lat: 0, lng: 0 });

  return (
    <div className="flex flex-col h-screen bg-neutral-950 text-white">
      
      {/* Header */}
      <header className="flex flex-col lg:flex-row items-center justify-between p-3 lg:p-4 bg-neutral-900 border-b border-neutral-800 gap-3 lg:gap-0">
        <div className="flex flex-col sm:flex-row items-center gap-4 w-full lg:w-auto justify-between lg:justify-start">
          <div className="flex items-center justify-between w-full sm:w-auto">
            <div className="flex items-center gap-2">
              <Timer className="w-6 h-6 text-red-500" />
              <h1 className="text-xl font-bold tracking-tight">R9 Telemetry</h1>
            </div>
            {/* Badge on mobile */}
            <div className="sm:hidden block">
              {activeTab === 'telemetry' && activeTrack && !isEditing && (
                <span className="px-3 py-1 text-xs font-semibold text-emerald-900 bg-emerald-500 rounded-full cursor-pointer hover:bg-emerald-400 text-center inline-block max-w-[120px] truncate" onClick={() => setActiveTab('config')}>
                  📍 {activeTrack.name}
                </span>
              )}
            </div>
          </div>

          <div className="flex bg-neutral-800 p-1 rounded-md w-full sm:w-auto overflow-x-auto">
            <button
              onClick={() => setActiveTab('telemetry')}
              className={`flex-1 sm:flex-none px-4 py-1.5 text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'telemetry' ? 'bg-neutral-700 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
            >
              Telemetry
            </button>
            <button
              onClick={() => setActiveTab('stats')}
              className={`flex-1 sm:flex-none px-4 py-1.5 text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'stats' ? 'bg-neutral-700 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
            >
              Statistics
            </button>
            <button
              onClick={() => setActiveTab('config')}
              className={`flex-1 sm:flex-none px-4 py-1.5 text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'config' ? 'bg-neutral-700 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
            >
              Config
            </button>
          </div>
        </div>
        
        <div className="flex flex-wrap items-center justify-center lg:justify-end gap-2 w-full lg:w-auto">
          {/* Badge on Desktop */}
          <div className="hidden sm:block">
            {activeTab === 'telemetry' && activeTrack && !isEditing && (
              <span className="px-3 py-1 text-xs font-semibold text-emerald-900 bg-emerald-500 rounded-full cursor-pointer hover:bg-emerald-400 truncate max-w-[200px] inline-block" onClick={() => setActiveTab('config')}>
                📍 {activeTrack.name}
              </span>
            )}
          </div>
          {activeTab === 'telemetry' && trackPoints.length > 0 && !activeTrack && !isEditing && (
            <button 
              onClick={enterEditMode}
              className="flex items-center gap-2 px-3 py-2 text-sm font-medium transition-colors bg-neutral-800 text-emerald-400 rounded-md hover:bg-neutral-700"
            >
              <Edit2 className="w-4 h-4" />
              Create Track
            </button>
          )}
          <input 
            type="file" 
            accept=".txt,.csv,.vbo" 
            className="hidden" 
            ref={fileInputRef}
            onChange={handleFileUpload}
          />
          <button 
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium transition-colors bg-red-600 rounded-md hover:bg-red-700"
          >
            <Upload className="w-4 h-4" />
            Upload Session
          </button>
        </div>
      </header>

      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {activeTab === 'telemetry' && (
          <div className="flex flex-col flex-1 overflow-y-auto md:overflow-hidden md:flex-row">
            {/* Main Content Area (Map & Chart) */}
            <div className="flex flex-col flex-none md:flex-1 min-w-0 border-r border-neutral-800 relative">
              {trackPoints.length === 0 && !activeTrack ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-neutral-500 bg-neutral-950 z-10 min-h-[45vh]">
                  <Timer className="w-16 h-16 mb-4 opacity-20" />
                  <p className="text-lg">No track data loaded.</p>
                  <p className="text-sm">Upload a session or select one from the sidebar.</p>
                </div>
              ) : null}

              {/* Map Section (Top/Left) */}
              <div className="h-[45vh] md:h-auto md:flex-1 relative">
                <TrackMap 
                  points={visiblePoints}
                  gateDef={activeGateDef}
                  sectors={activeSectors}
                  currentTime={currentTime}
                  isEditing={isEditing}
                  mapOffset={activeMapOffset}
                  focusKey={`${mapFocusKey}_lap_${selectedLap}`}
                  highlightRange={zoomWindow}
                  onMapClick={handleMapClick}
                  onCenterDrag={handleCenterDrag}
                />
                <div className="absolute p-2 text-xs rounded shadow bg-black/60 top-4 left-4 backdrop-blur-sm pointer-events-none">
                  <p>{isEditing ? "Drag the green handle to move Start/Finish, or use sliders to rotate." : "Select a lap to isolate it, or click Create Track."}</p>
                </div>

                {isEditing && tempGateCenter && (
                   <TrackEditor 
                     bearing={tempBearing}
                     width={tempWidth}
                     mapOffset={activeMapOffset}
                     isUpdating={!!activeTrack}
                     onChange={handleEditorChange}
                     onSave={handleSaveTrack}
                     onCancel={handleCancelEdit}
                   />
                )}
              </div>
              
              {/* Chart Section (Bottom/Right) */}
              <div className="h-[25vh] md:h-[30vh] border-t border-neutral-800 p-2 sm:p-4 bg-neutral-900">
                <TelemetryChart 
                  points={visiblePoints} 
                  currentTime={currentTime}
                  onTimeScrub={setCurrentTime}
                  onZoomChange={(startIdx, endIdx) => setZoomWindow([startIdx, endIdx])}
                />
              </div>
            </div>

            {/* Sidebar (Session History) */}
            <div className="w-full md:w-80 bg-neutral-900 min-h-[30vh] md:min-h-0 z-20">
              <SessionSidebar 
                currentTrackName={activeTrack?.name || null}
                currentSessionId={currentSessionId}
                laps={laps}
                trackPoints={trackPoints}
                selectedLap={selectedLap}
                onSelectLap={setSelectedLap}
                onSelectSession={handleSelectSession}
                onClearSession={() => {
                  setTrackPoints([]);
                  setLaps([]);
                  setActiveTrack(null);
                  setCurrentSessionId(null);
                }}
                refreshTrigger={refreshTrigger}
              />
            </div>
          </div>
        )}

        {activeTab === 'stats' && (
          <StatisticsTab />
        )}

        {activeTab === 'config' && (
          <ConfigPanel 
            onSelectTrack={(track) => {
              setActiveTab('telemetry');
              setActiveTrack(track);
              setIsEditing(false);
              setTempGateCenter(null);
              processLaps(trackPoints, track);
              setMapFocusKey('track_' + track.id + '_' + Date.now());
            }}
            onEditTrack={(track) => {
              setActiveTab('telemetry');
              setActiveTrack(track);
              setIsEditing(true);
              setTempGateCenter(track.centerLngLat);
              setTempBearing(track.bearing);
              setTempWidth(track.widthMeters);
              setTempOffsetLat(track.mapOffset?.lat || 0);
              setTempOffsetLng(track.mapOffset?.lng || 0);
              processLaps(trackPoints, null, track.centerLngLat, track.bearing, track.widthMeters);
              setMapFocusKey('edit_' + track.id + '_' + Date.now());
            }}
          />
        )}
      </div>

      {duplicateUpload && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-neutral-800 bg-neutral-950">
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-500" />
                Duplicate Session
              </h2>
              <button onClick={() => setDuplicateUpload(null)} className="text-neutral-400 hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 text-sm text-neutral-300 space-y-4">
              <p>A session with the exact same start and end time already exists in the database.</p>
              <div className="bg-neutral-950 p-3 rounded border border-neutral-800">
                <p><span className="text-neutral-500">Existing ID:</span> {duplicateUpload.existing.id}</p>
                <p><span className="text-neutral-500">Uploaded:</span> {new Date(duplicateUpload.existing.created_at).toLocaleString()}</p>
                <p><span className="text-neutral-500">Rider:</span> {duplicateUpload.existing.rider_name || 'None'}</p>
              </div>
              <p>Do you want to replace it, or save this as a new independent session?</p>
            </div>
            <div className="p-4 border-t border-neutral-800 bg-neutral-950 flex justify-end gap-2">
              <button 
                onClick={() => setDuplicateUpload(null)}
                className="px-4 py-2 text-sm font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
              >
                Cancel
              </button>
              <button 
                onClick={async () => {
                  try {
                    await deleteSession(duplicateUpload.existing.id);
                    const sessionMeta = await uploadSession(duplicateUpload.file, { force: true });
                    setCurrentSessionId(sessionMeta.id);
                    const points = await fetchSessionData(sessionMeta.id);
                    await loadSessionPoints(points, sessionMeta.id);
                    setRefreshTrigger(prev => prev + 1);
                    setDuplicateUpload(null);
                  } catch (e) {
                    alert("Failed to replace session.");
                  }
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-500 rounded transition-colors"
              >
                Replace Old
              </button>
              <button 
                onClick={async () => {
                  try {
                    const sessionMeta = await uploadSession(duplicateUpload.file, { force: true });
                    setCurrentSessionId(sessionMeta.id);
                    const points = await fetchSessionData(sessionMeta.id);
                    await loadSessionPoints(points, sessionMeta.id);
                    setRefreshTrigger(prev => prev + 1);
                    setDuplicateUpload(null);
                  } catch (e) {
                    alert("Failed to save as new.");
                  }
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors"
              >
                Save as New
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
