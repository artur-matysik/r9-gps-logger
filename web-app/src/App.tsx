import { useState, useRef, useMemo } from 'react';
import { Upload, Timer, Edit2, X, AlertTriangle } from 'lucide-react';
import type { TrackPoint } from './utils/telemetryParser';
import { detectLaps, generateGateLine } from './utils/lapTimer';
import type { Lap, GateDef } from './utils/lapTimer';
import { findNearbyTrack, saveTrack, editTrack, normalizeTrack } from './utils/trackManager';
import type { SavedTrack } from './utils/trackManager';
import { analyzeLapTurns } from './utils/turnAnalyzer';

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
  const [tempTrack, setTempTrack] = useState<SavedTrack | null>(null);
  const [editorTab, setEditorTab] = useState<'sf' | 'sectors' | 'turns' | 'refLine'>('sf');
  const [editingTarget, setEditingTarget] = useState<{
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  }>({ type: 'startFinish' });

  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const [mapFocusKey, setMapFocusKey] = useState<string>('init');
  const [showTrackLayout, setShowTrackLayout] = useState<boolean>(false);

  // Tabs & Navigation
  const [activeTab, setActiveTab] = useState<'telemetry' | 'stats' | 'config'>('telemetry');
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const [zoomWindow, setZoomWindow] = useState<[number, number] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);

  const processLaps = async (points: TrackPoint[], track: SavedTrack | null, overrideSessionId?: string) => {
    if (!track) {
      setLaps([]);
      return;
    }

    const sfGate: GateDef = {
      id: track.id,
      bearing: track.startFinish.bearing,
      line: generateGateLine(track.startFinish.centerLngLat, track.startFinish.bearing, track.startFinish.widthMeters)
    };

    const sectorGates: GateDef[] = (track.sectors || [])
      .map((s): GateDef | null => {
        const turn = (track.turns || []).find(t => t.id === s.turnId);
        if (!turn) return null;
        const gate = s.boundary === 'entry' ? turn.entryGate : turn.exitGate;
        if (!gate) return null;
        return {
          id: s.id,
          bearing: gate.bearing,
          widthMeters: gate.widthMeters,
          line: generateGateLine(gate.centerLngLat, gate.bearing, gate.widthMeters)
        };
      })
      .filter((g): g is GateDef => g !== null);

    const detectedLaps = detectLaps(points, sfGate, sectorGates);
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
  };

  const loadSessionPoints = async (points: TrackPoint[], sessionId?: string) => {
    setTrackPoints(points);
    setLaps([]);
    setSelectedLap(null);
    setZoomWindow(null);
    setActiveTrack(null);
    setTempTrack(null);
    setIsEditing(false);
    setSelectedTurnId(null);
    setMapFocusKey('file_' + Date.now());

    if (points.length > 0) {
      setCurrentTime(points[0].time);
      
      const startLngLat: [number, number] = [points[0].lng, points[0].lat];
      const nearbyTrack = findNearbyTrack(startLngLat, 5); 
      
      if (nearbyTrack) {
        setActiveTrack(nearbyTrack);
        await processLaps(points, nearbyTrack, sessionId);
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

  // Immediate incorporation of edited track values into current session
  const handleEditorTrackChange = (updatedTrack: SavedTrack) => {
    setTempTrack(updatedTrack);
    processLaps(trackPoints, updatedTrack);
  };

  const handleMapClick = (lat: number, lng: number) => {
    if (trackPoints.length === 0 || !isEditing || !tempTrack) return;
    
    if (editingTarget.type === 'startFinish') {
      const updated: SavedTrack = {
        ...tempTrack,
        startFinish: { ...tempTrack.startFinish, centerLngLat: [lng, lat] }
      };
      handleEditorTrackChange(updated);
    } else if (editingTarget.type === 'turn' && editingTarget.turnId) {
      const updatedTurns = tempTrack.turns.map(t => {
        if (t.id !== editingTarget.turnId) return t;
        if (editingTarget.element === 'entry') {
          return { ...t, entryGate: { ...t.entryGate, centerLngLat: [lng, lat] as [number, number] } };
        } else if (editingTarget.element === 'exit') {
          return { ...t, exitGate: { ...t.exitGate, centerLngLat: [lng, lat] as [number, number] } };
        } else {
          return { ...t, apex: { ...t.apex, centerLngLat: [lng, lat] as [number, number] } };
        }
      });
      handleEditorTrackChange({ ...tempTrack, turns: updatedTurns });
    }
  };

  const handleCenterDrag = (lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    const updated: SavedTrack = {
      ...tempTrack,
      startFinish: { ...tempTrack.startFinish, centerLngLat: [lng, lat] }
    };
    handleEditorTrackChange(updated);
  };

  const handleTurnGateDrag = (turnId: string, gateType: 'entry' | 'exit', lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    const updatedTurns = tempTrack.turns.map(t => {
      if (t.id !== turnId) return t;
      return {
        ...t,
        [gateType === 'entry' ? 'entryGate' : 'exitGate']: {
          ...t[gateType === 'entry' ? 'entryGate' : 'exitGate'],
          centerLngLat: [lng, lat] as [number, number]
        }
      };
    });
    handleEditorTrackChange({ ...tempTrack, turns: updatedTurns });
  };

  const handleApexDrag = (turnId: string, lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    const updatedTurns = tempTrack.turns.map(t => {
      if (t.id !== turnId) return t;
      return {
        ...t,
        apex: { ...t.apex, centerLngLat: [lng, lat] as [number, number] }
      };
    });
    handleEditorTrackChange({ ...tempTrack, turns: updatedTurns });
  };

  const handleSaveTrack = () => {
    if (!tempTrack) return;
    
    if (activeTrack && activeTrack.id === tempTrack.id) {
      const updated = editTrack(tempTrack);
      setActiveTrack(updated);
      setIsEditing(false);
      setTempTrack(null);
      processLaps(trackPoints, updated);
      setMapFocusKey('track_' + updated.id + '_' + Date.now());
      alert("Track definition updated successfully!");
    } else {
      let trackName = tempTrack.name;
      if (!trackName || trackName === 'New Track' || trackName.trim() === '') {
        const entered = prompt("Enter a name for this track (e.g., Sepang International Circuit):");
        if (!entered) return;
        trackName = entered.trim();
      }
      const newTrack = saveTrack({
        ...tempTrack,
        name: trackName
      });
      setActiveTrack(newTrack);
      setIsEditing(false);
      setTempTrack(null);
      processLaps(trackPoints, newTrack);
      setMapFocusKey('track_' + newTrack.id + '_' + Date.now());
      alert("Track saved! It will automatically load for future sessions near this location.");
    }
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setTempTrack(null);
    if (activeTrack) {
      processLaps(trackPoints, activeTrack);
    } else {
      setLaps([]);
    }
  };

  const enterEditMode = () => {
    setIsEditing(true);
    if (activeTrack) {
      setTempTrack(JSON.parse(JSON.stringify(activeTrack)));
      setEditorTab('sf');
      setEditingTarget({ type: 'startFinish' });
      processLaps(trackPoints, activeTrack);
    } else {
      const midPoint = trackPoints.length > 0 
        ? trackPoints[Math.floor(trackPoints.length / 2)] 
        : { lng: 0, lat: 0 };

      const draft: SavedTrack = normalizeTrack({
        name: 'New Track',
        startFinish: {
          centerLngLat: [midPoint.lng, midPoint.lat],
          bearing: 0,
          widthMeters: 15
        },
        sectors: [],
        turns: []
      });

      setTempTrack(draft);
      setEditorTab('sf');
      setEditingTarget({ type: 'startFinish' });
      processLaps(trackPoints, draft);
    }
  };

  const displayTrack = isEditing ? tempTrack : activeTrack;

  const activeGateDef: GateDef | null = displayTrack ? {
    id: displayTrack.id,
    bearing: displayTrack.startFinish.bearing,
    widthMeters: displayTrack.startFinish.widthMeters,
    line: generateGateLine(displayTrack.startFinish.centerLngLat, displayTrack.startFinish.bearing, displayTrack.startFinish.widthMeters)
  } : null;

  const visiblePoints = selectedLap !== null 
    ? laps.find(l => l.lapNumber === selectedLap)?.points || []
    : trackPoints;

  const currentLap = selectedLap !== null 
    ? laps.find(l => l.lapNumber === selectedLap) 
    : (laps.length > 0 ? laps.reduce((best, l) => (l.lapTimeMs < best.lapTimeMs ? l : best), laps[0]) : null);

  // Turn metrics for the selected lap
  const turnMetrics = useMemo(() => {
    if (!displayTrack || !displayTrack.turns || displayTrack.turns.length === 0 || !currentLap) return [];
    return analyzeLapTurns(currentLap.points, displayTrack.turns, displayTrack.referenceLine);
  }, [displayTrack, currentLap]);

  const activeMapOffset = displayTrack?.mapOffset || { lat: 0, lng: 0 };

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
            <div className="sm:hidden flex items-center gap-2">
              {activeTab === 'telemetry' && activeTrack && !isEditing && (
                <>
                  <span className="px-3 py-1 text-xs font-semibold text-emerald-900 bg-emerald-500 rounded-full cursor-pointer hover:bg-emerald-400 text-center inline-block max-w-[120px] truncate" onClick={() => setActiveTab('config')}>
                    📍 {activeTrack.name}
                  </span>
                  <label className="flex items-center gap-1 text-xs text-neutral-400 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showTrackLayout}
                      onChange={(e) => setShowTrackLayout(e.target.checked)}
                      className="rounded bg-neutral-800 border-neutral-700 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
                    />
                    <span>Layout</span>
                  </label>
                </>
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
          <div className="hidden sm:flex items-center gap-3">
            {activeTab === 'telemetry' && activeTrack && !isEditing && (
              <>
                <span className="px-3 py-1 text-xs font-semibold text-emerald-900 bg-emerald-500 rounded-full cursor-pointer hover:bg-emerald-400 truncate max-w-[200px] inline-block" onClick={() => setActiveTab('config')}>
                  📍 {activeTrack.name}
                </span>
                <label className="flex items-center gap-1.5 text-xs text-neutral-300 hover:text-white cursor-pointer select-none bg-neutral-800/80 px-2 py-1 rounded border border-neutral-700">
                  <input
                    type="checkbox"
                    checked={showTrackLayout}
                    onChange={(e) => setShowTrackLayout(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer"
                  />
                  <span>Show Layout</span>
                </label>
              </>
            )}
          </div>
          {activeTab === 'telemetry' && trackPoints.length > 0 && !isEditing && (
            <button 
              onClick={enterEditMode}
              className="flex items-center gap-2 px-3 py-2 text-sm font-medium transition-colors bg-neutral-800 text-emerald-400 rounded-md hover:bg-neutral-700"
            >
              <Edit2 className="w-4 h-4" />
              {activeTrack ? 'Edit Track' : 'Create Track'}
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
                  sectors={displayTrack?.sectors || []}
                  turns={displayTrack?.turns || []}
                  referenceLine={displayTrack?.referenceLine || null}
                  selectedTurnId={selectedTurnId}
                  showTrackLayout={showTrackLayout}
                  currentTime={currentTime}
                  isEditing={isEditing}
                  editingTarget={editingTarget}
                  mapOffset={activeMapOffset}
                  focusKey={`${mapFocusKey}_lap_${selectedLap}`}
                  highlightRange={zoomWindow}
                  onMapClick={handleMapClick}
                  onCenterDrag={handleCenterDrag}
                  onTurnGateDrag={handleTurnGateDrag}
                  onApexDrag={handleApexDrag}
                />
                <div className="absolute p-2 text-xs rounded shadow bg-black/60 top-4 left-4 backdrop-blur-sm pointer-events-none">
                  <p>{isEditing ? "Drag gates/apex on map or use editor tabs to define turns, sectors, and reference line." : "Select a lap to isolate it, or click Edit Track to configure sectors and turns."}</p>
                </div>

                {isEditing && tempTrack && (
                   <TrackEditor 
                     track={tempTrack}
                     activeLapPoints={visiblePoints}
                     selectedLap={currentLap}
                     laps={laps}
                     isUpdating={!!activeTrack}
                     activeTab={editorTab}
                     onTabChange={setEditorTab}
                     editingTarget={editingTarget}
                     onEditingTargetChange={setEditingTarget}
                     onChange={handleEditorTrackChange}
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

            {/* Sidebar (Session History & Lap/Turn Analytics) */}
            <div className="w-full md:w-88 bg-neutral-900 min-h-[30vh] md:min-h-0 z-20">
              <SessionSidebar 
                currentTrackName={activeTrack?.name || null}
                currentTrack={displayTrack}
                currentSessionId={currentSessionId}
                laps={laps}
                trackPoints={trackPoints}
                selectedLap={selectedLap}
                turnMetrics={turnMetrics}
                selectedTurnId={selectedTurnId}
                onSelectLap={setSelectedLap}
                onSelectTurn={setSelectedTurnId}
                onSelectSession={handleSelectSession}
                onClearSession={() => {
                  setTrackPoints([]);
                  setLaps([]);
                  setActiveTrack(null);
                  setCurrentSessionId(null);
                  setSelectedTurnId(null);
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
              setTempTrack(null);
              processLaps(trackPoints, track);
              setMapFocusKey('track_' + track.id + '_' + Date.now());
            }}
            onEditTrack={(track) => {
              setActiveTab('telemetry');
              setActiveTrack(track);
              setIsEditing(true);
              setTempTrack(JSON.parse(JSON.stringify(track)));
              setEditorTab('sf');
              setEditingTarget({ type: 'startFinish' });
              processLaps(trackPoints, track);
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
