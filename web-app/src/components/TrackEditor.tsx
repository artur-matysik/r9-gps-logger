import { useState, useRef } from 'react';
import type { SavedTrack, TrackSector, TrackTurn, ReferenceLine, ReferencePoint } from '../utils/trackManager';
import type { TrackPoint } from '../utils/telemetryParser';
import type { Lap } from '../utils/lapTimer';
import { formatLapTime } from '../utils/lapTimer';
import { Compass, Route, FileCheck, Trash2, Plus, Upload, Crosshair, Trophy } from 'lucide-react';

interface TrackEditorProps {
  track: SavedTrack;
  activeLapPoints?: TrackPoint[];
  selectedLap?: Lap | null;
  laps?: Lap[];
  isUpdating?: boolean;
  activeTab: 'sf' | 'sectors' | 'turns' | 'refLine';
  onTabChange: (tab: 'sf' | 'sectors' | 'turns' | 'refLine') => void;
  editingTarget: {
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  };
  onEditingTargetChange: (target: {
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  }) => void;
  onChange: (updatedTrack: SavedTrack) => void;
  onSave: () => void;
  onCancel: () => void;
}

export default function TrackEditor({
  track,
  activeLapPoints = [],
  selectedLap,
  laps = [],
  isUpdating,
  activeTab,
  onTabChange,
  editingTarget,
  onEditingTargetChange,
  onChange,
  onSave,
  onCancel
}: TrackEditorProps) {
  const currentOffsetLat = track.mapOffset?.lat || 0;
  const currentOffsetLng = track.mapOffset?.lng || 0;
  const refFileInputRef = useRef<HTMLInputElement>(null);

  const [selectedSectorId, setSelectedSectorId] = useState<string>(
    track.sectors[0]?.id || ''
  );
  const [selectedTurnId, setSelectedTurnId] = useState<string>(
    track.turns[0]?.id || ''
  );

  const NUDGE_STEP = 0.000009; // ~1 meter

  // 1. S/F Changes
  const handleSFChange = (bearing: number, width: number, offsetLat: number, offsetLng: number) => {
    onChange({
      ...track,
      startFinish: {
        ...track.startFinish,
        bearing,
        widthMeters: width
      },
      mapOffset: { lat: offsetLat, lng: offsetLng }
    });
  };

  // 2. Sector Management
  const handleAddSector = () => {
    if (track.turns.length === 0) {
      alert("Please define turns first. Sectors are marked by corner entry or exit gates.");
      return;
    }
    const nextOrder = track.sectors.length + 1;
    const defaultTurn = track.turns[Math.min(nextOrder - 1, track.turns.length - 1)];
    const newSector: TrackSector = {
      id: `sec_${Date.now()}`,
      name: `Sector ${nextOrder}`,
      order: nextOrder,
      turnId: defaultTurn.id,
      boundary: 'exit'
    };
    const updatedSectors = [...track.sectors, newSector];
    setSelectedSectorId(newSector.id);
    onChange({ ...track, sectors: updatedSectors });
  };

  const handleUpdateSector = (sectorId: string, updates: Partial<TrackSector>) => {
    const updatedSectors = track.sectors.map(s => (s.id === sectorId ? { ...s, ...updates } : s));
    onChange({ ...track, sectors: updatedSectors });
  };

  const handleDeleteSector = (sectorId: string) => {
    const filtered = track.sectors.filter(s => s.id !== sectorId).map((s, idx) => ({ ...s, order: idx + 1 }));
    setSelectedSectorId(filtered[0]?.id || '');
    onChange({ ...track, sectors: filtered });
  };

  // 3. Turn Management
  const handleAddTurn = () => {
    const nextNum = track.turns.length + 1;
    const baseLngLat = track.startFinish.centerLngLat;
    const newTurn: TrackTurn = {
      id: `turn_${Date.now()}`,
      turnNumber: nextNum,
      name: `Turn ${nextNum}`,
      direction: 'right',
      entryGate: {
        centerLngLat: [baseLngLat[0] + 0.0008 * nextNum, baseLngLat[1] + 0.0008 * nextNum],
        bearing: (track.startFinish.bearing + 45) % 360,
        widthMeters: 20
      },
      exitGate: {
        centerLngLat: [baseLngLat[0] + 0.0012 * nextNum, baseLngLat[1] + 0.0012 * nextNum],
        bearing: (track.startFinish.bearing + 90) % 360,
        widthMeters: 20
      },
      apex: {
        centerLngLat: [baseLngLat[0] + 0.0010 * nextNum, baseLngLat[1] + 0.0010 * nextNum],
        curbPosition: 'inside_right'
      }
    };
    const updatedTurns = [...track.turns, newTurn];
    setSelectedTurnId(newTurn.id);
    onEditingTargetChange({ type: 'turn', turnId: newTurn.id, element: 'apex' });
    onChange({ ...track, turns: updatedTurns });
  };

  const handleUpdateTurn = (turnId: string, updates: Partial<TrackTurn>) => {
    const updatedTurns = track.turns.map(t => (t.id === turnId ? { ...t, ...updates } : t));
    onChange({ ...track, turns: updatedTurns });
  };

  const handleDeleteTurn = (turnId: string) => {
    const filtered = track.turns.filter(t => t.id !== turnId).map((t, idx) => ({ ...t, turnNumber: idx + 1 }));
    setSelectedTurnId(filtered[0]?.id || '');
    onChange({ ...track, turns: filtered });
  };

  // 4. Reference Line Management
  const handleSetLapAsReference = (lapToUse: Lap) => {
    if (!lapToUse || !lapToUse.points || lapToUse.points.length < 5) {
      alert("No valid lap trajectory points available.");
      return;
    }
    const refPoints: ReferencePoint[] = lapToUse.points.map(p => ({
      lat: p.lat,
      lng: p.lng,
      speedKmH: p.speedKmH
    }));

    const refLine: ReferenceLine = {
      id: `ref_${Date.now()}`,
      name: `Lap ${lapToUse.lapNumber} Reference (${formatLapTime(lapToUse.lapTimeMs)})`,
      lapTimeMs: lapToUse.lapTimeMs,
      createdAt: new Date().toISOString(),
      points: refPoints
    };

    onChange({ ...track, referenceLine: refLine });
    alert(`Lap ${lapToUse.lapNumber} set as the reference line!`);
  };

  const handleDeleteReferenceLine = () => {
    if (confirm("Delete the reference line for this track?")) {
      onChange({ ...track, referenceLine: null });
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        let points: ReferencePoint[] = [];

        if (file.name.endsWith('.json')) {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed)) {
            points = parsed.map(p => ({
              lat: Number(p.lat || p.latitude),
              lng: Number(p.lng || p.lon || p.longitude),
              speedKmH: Number(p.speedKmH || p.speed || 0)
            }));
          } else if (Array.isArray(parsed.points)) {
            points = parsed.points.map((p: any) => ({
              lat: Number(p.lat || p.latitude),
              lng: Number(p.lng || p.lon || p.longitude),
              speedKmH: Number(p.speedKmH || p.speed || 0)
            }));
          }
        } else {
          // CSV parsing
          const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
          const headers = lines[0].toLowerCase().split(',');
          const latIdx = headers.findIndex(h => h.includes('lat'));
          const lngIdx = headers.findIndex(h => h.includes('lon') || h.includes('lng'));
          const speedIdx = headers.findIndex(h => h.includes('speed'));

          if (latIdx !== -1 && lngIdx !== -1) {
            for (let i = 1; i < lines.length; i++) {
              const cols = lines[i].split(',');
              const lat = parseFloat(cols[latIdx]);
              const lng = parseFloat(cols[lngIdx]);
              const speed = speedIdx !== -1 ? parseFloat(cols[speedIdx]) : 0;
              if (!isNaN(lat) && !isNaN(lng)) {
                points.push({ lat, lng, speedKmH: isNaN(speed) ? 0 : speed });
              }
            }
          }
        }

        if (points.length < 2) {
          alert("Invalid reference line file. Expected coordinates (lat, lng).");
          return;
        }

        const newRef: ReferenceLine = {
          id: `ref_${Date.now()}`,
          name: file.name.replace(/\.[^/.]+$/, ""),
          createdAt: new Date().toISOString(),
          points
        };

        onChange({ ...track, referenceLine: newRef });
        alert(`Successfully imported reference line with ${points.length} points!`);
      } catch (err) {
        console.error("Failed to parse reference file", err);
        alert("Failed to parse reference line file. Please ensure it is valid JSON or CSV.");
      }
    };
    reader.readAsText(file);
  };

  const activeSector = track.sectors.find(s => s.id === selectedSectorId) || track.sectors[0];
  const activeTurn = track.turns.find(t => t.id === selectedTurnId) || track.turns[0];

  // Find fastest lap across all session laps
  const validLaps = (laps || []).filter(l => l.lapTimeMs > 0);
  const fastestLap = validLaps.length > 0
    ? validLaps.reduce((best, l) => (l.lapTimeMs < best.lapTimeMs ? l : best), validLaps[0])
    : null;

  return (
    <div className="absolute top-4 right-4 w-84 bg-neutral-900 border border-neutral-700 rounded-xl shadow-2xl p-4 text-white z-20 backdrop-blur-md bg-opacity-95 flex flex-col max-h-[90vh] overflow-hidden">
      
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-neutral-800">
        <div>
          <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Route className="w-4 h-4 text-emerald-400" />
            Track Definition Editor
          </h3>
          <p className="text-[11px] text-neutral-400 truncate max-w-[200px]">{track.name}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-4 gap-1 p-1 bg-neutral-950 rounded-lg my-3 border border-neutral-800 text-[11px] font-semibold">
        <button
          onClick={() => {
            onTabChange('sf');
            onEditingTargetChange({ type: 'startFinish' });
          }}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'sf' ? 'bg-emerald-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          S / F
        </button>
        <button
          onClick={() => {
            onTabChange('sectors');
            if (activeSector) onEditingTargetChange({ type: 'sector', sectorId: activeSector.id });
          }}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'sectors' ? 'bg-amber-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          Sectors ({track.sectors.length})
        </button>
        <button
          onClick={() => {
            onTabChange('turns');
            if (activeTurn) onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'apex' });
          }}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'turns' ? 'bg-purple-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          Turns ({track.turns.length})
        </button>
        <button
          onClick={() => onTabChange('refLine')}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'refLine' ? 'bg-sky-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          Ref Line
        </button>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
        
        {/* TAB 1: START/FINISH */}
        {activeTab === 'sf' && (
          <div className="space-y-4">
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <label className="text-neutral-400 mb-1 flex justify-between font-medium">
                Gate Direction (Bearing)
                <span className="text-emerald-400 font-mono font-bold">{track.startFinish.bearing}°</span>
              </label>
              <input 
                type="range" min="0" max="359" value={track.startFinish.bearing}
                onChange={(e) => handleSFChange(parseInt(e.target.value), track.startFinish.widthMeters, currentOffsetLat, currentOffsetLng)}
                className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
              />
            </div>

            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <label className="text-neutral-400 mb-1 flex justify-between font-medium">
                Gate Width
                <span className="text-emerald-400 font-mono font-bold">{track.startFinish.widthMeters}m</span>
              </label>
              <input 
                type="range" min="5" max="30" value={track.startFinish.widthMeters}
                onChange={(e) => handleSFChange(track.startFinish.bearing, parseInt(e.target.value), currentOffsetLat, currentOffsetLng)}
                className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
              />
            </div>

            <div className="bg-neutral-950 p-3 rounded-lg border border-neutral-800">
              <label className="text-neutral-400 mb-2 block text-center font-medium">
                Map Offset Calibration
              </label>
              <div className="flex flex-col items-center gap-1">
                <button 
                  onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat + NUDGE_STEP, currentOffsetLng)}
                  className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                >↑</button>
                <div className="flex gap-4">
                  <button 
                    onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat, currentOffsetLng - NUDGE_STEP)}
                    className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                  >←</button>
                  <button 
                    onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat, currentOffsetLng + NUDGE_STEP)}
                    className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                  >→</button>
                </div>
                <button 
                  onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat - NUDGE_STEP, currentOffsetLng)}
                  className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                >↓</button>
              </div>
            </div>
            <p className="text-[11px] text-neutral-500 italic text-center">Drag the green S/F handle directly on the map to relocate.</p>
          </div>
        )}

        {/* TAB 2: SECTORS */}
        {activeTab === 'sectors' && (
          <div className="space-y-3">
            <button
              onClick={handleAddSector}
              className="w-full flex items-center justify-center gap-1.5 bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-600/40 py-2 rounded-lg font-semibold transition-colors"
            >
              <Plus className="w-4 h-4" /> Add Split Gate (Sector)
            </button>

            {track.sectors.length === 0 ? (
              <div className="text-center py-6 text-neutral-500">
                <p>No split sectors defined.</p>
                <p className="text-[11px] mt-1">Add splits to track Sector 1, 2, 3 times.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex gap-1 overflow-x-auto pb-1">
                  {track.sectors.map(sec => (
                    <button
                      key={sec.id}
                      onClick={() => {
                        setSelectedSectorId(sec.id);
                        onEditingTargetChange({ type: 'sector', sectorId: sec.id });
                      }}
                      className={`px-3 py-1 rounded font-medium whitespace-nowrap transition-colors ${selectedSectorId === sec.id ? 'bg-amber-500 text-black font-bold' : 'bg-neutral-800 text-neutral-400 hover:text-white'}`}
                    >
                      {sec.name}
                    </button>
                  ))}
                </div>

                {activeSector && (
                  <div className="bg-neutral-950 p-3 rounded-lg border border-neutral-800 space-y-3 mt-2">
                    <div className="flex items-center justify-between">
                      <input
                        type="text"
                        value={activeSector.name}
                        onChange={(e) => handleUpdateSector(activeSector.id, { name: e.target.value })}
                        className="bg-neutral-800 border border-neutral-700 px-2 py-1 rounded text-white font-medium w-40"
                      />
                      <button
                        onClick={() => handleDeleteSector(activeSector.id)}
                        className="p-1.5 text-neutral-400 hover:text-red-400 hover:bg-neutral-800 rounded transition-colors"
                        title="Delete Sector"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Sector Divider Placement (Purely marked by gates of defined turns) */}
                    {track.turns.length === 0 ? (
                      <p className="text-amber-400/80 text-[11px] bg-amber-950/20 p-2.5 rounded border border-amber-500/20 text-center">
                        Define turns first to place sector boundaries at corner entry/exit gates.
                      </p>
                    ) : (
                      <div className="bg-neutral-900/90 p-3 rounded-lg border border-neutral-800 space-y-2">
                        <label className="text-amber-300 font-semibold flex items-center gap-1.5 text-xs">
                          <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                          Sector Boundary (Corner Gate)
                        </label>
                        <select
                          value={`${activeSector.turnId}:${activeSector.boundary}`}
                          onChange={(e) => {
                            const [turnId, boundary] = e.target.value.split(':') as [string, 'entry' | 'exit'];
                            const turn = track.turns.find(t => t.id === turnId);
                            handleUpdateSector(activeSector.id, {
                              turnId,
                              boundary,
                              name: `Sector ${activeSector.order} (T${turn?.turnNumber ?? ''} ${boundary === 'entry' ? 'In' : 'Out'})`
                            });
                          }}
                          className="w-full bg-neutral-800 border border-neutral-700 rounded px-2.5 py-2 text-white text-xs focus:outline-none focus:border-amber-500 cursor-pointer"
                        >
                          <option value="" disabled>-- Select Corner Boundary --</option>
                          {track.turns.map(t => (
                            <optgroup key={t.id} label={`Turn ${t.turnNumber}: ${t.name}`}>
                              <option value={`${t.id}:entry`}>Turn {t.turnNumber} Entry ({t.name})</option>
                              <option value={`${t.id}:exit`}>Turn {t.turnNumber} Exit ({t.name})</option>
                            </optgroup>
                          ))}
                        </select>

                        {(() => {
                          const linkedTurn = track.turns.find(t => t.id === activeSector.turnId);
                          if (!linkedTurn) return null;
                          const linkedGate = activeSector.boundary === 'entry' ? linkedTurn.entryGate : linkedTurn.exitGate;
                          return (
                            <div className="text-[11px] text-neutral-400 bg-neutral-950 p-2.5 rounded border border-neutral-800 space-y-1 mt-2">
                              <div className="flex justify-between">
                                <span>Linked Corner:</span>
                                <span className="text-amber-400 font-semibold">T{linkedTurn.turnNumber} ({activeSector.boundary === 'entry' ? 'Entry Gate' : 'Exit Gate'})</span>
                              </div>
                              <div className="flex justify-between">
                                <span>Gate Width:</span>
                                <span className="font-mono text-neutral-300">{linkedGate?.widthMeters ?? 20}m</span>
                              </div>
                              <div className="flex justify-between">
                                <span>Gate Direction:</span>
                                <span className="font-mono text-neutral-300">{linkedGate?.bearing ?? 0}°</span>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: TURNS */}
        {activeTab === 'turns' && (
          <div className="space-y-3">
            <button
              onClick={handleAddTurn}
              className="w-full flex items-center justify-center gap-1.5 bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-600/40 py-2 rounded-lg font-semibold transition-colors"
            >
              <Plus className="w-4 h-4" /> Add Turn (Corner)
            </button>

            {track.turns.length === 0 ? (
              <div className="text-center py-6 text-neutral-500">
                <p>No turns configured.</p>
                <p className="text-[11px] mt-1">Define turns to analyze entry speed, min speed, exit speed & apex.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex gap-1 overflow-x-auto pb-1">
                  {track.turns.map(turn => (
                    <button
                      key={turn.id}
                      onClick={() => {
                        setSelectedTurnId(turn.id);
                        onEditingTargetChange({ type: 'turn', turnId: turn.id, element: 'apex' });
                      }}
                      className={`px-3 py-1 rounded font-medium whitespace-nowrap transition-colors ${selectedTurnId === turn.id ? 'bg-purple-600 text-white font-bold' : 'bg-neutral-800 text-neutral-400 hover:text-white'}`}
                    >
                      T{turn.turnNumber} ({turn.direction === 'left' ? 'L' : 'R'})
                    </button>
                  ))}
                </div>

                {activeTurn && (
                  <div className="bg-neutral-950 p-3 rounded-lg border border-neutral-800 space-y-3 mt-2">
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={activeTurn.name}
                        onChange={(e) => handleUpdateTurn(activeTurn.id, { name: e.target.value })}
                        className="bg-neutral-800 border border-neutral-700 px-2 py-1 rounded text-white font-medium flex-1"
                        placeholder="Turn Name"
                      />
                      <div className="flex bg-neutral-800 p-0.5 rounded border border-neutral-700 text-[10px]">
                        <button
                          onClick={() => handleUpdateTurn(activeTurn.id, { direction: 'left', apex: { ...activeTurn.apex, curbPosition: 'inside_left' } })}
                          className={`px-2 py-1 rounded font-bold ${activeTurn.direction === 'left' ? 'bg-purple-600 text-white' : 'text-neutral-400'}`}
                        >
                          Left
                        </button>
                        <button
                          onClick={() => handleUpdateTurn(activeTurn.id, { direction: 'right', apex: { ...activeTurn.apex, curbPosition: 'inside_right' } })}
                          className={`px-2 py-1 rounded font-bold ${activeTurn.direction === 'right' ? 'bg-purple-600 text-white' : 'text-neutral-400'}`}
                        >
                          Right
                        </button>
                      </div>
                      <button
                        onClick={() => handleDeleteTurn(activeTurn.id)}
                        className="p-1.5 text-neutral-400 hover:text-red-400 hover:bg-neutral-800 rounded transition-colors"
                        title="Delete Turn"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Turn Element Sub-selector */}
                    <div className="grid grid-cols-3 gap-1 bg-neutral-900 p-1 rounded border border-neutral-800 text-center font-semibold">
                      <button
                        onClick={() => onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'entry' })}
                        className={`py-1 rounded transition-colors ${editingTarget.element === 'entry' ? 'bg-cyan-600 text-white' : 'text-cyan-400 hover:bg-neutral-800'}`}
                      >
                        Entry In
                      </button>
                      <button
                        onClick={() => onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'apex' })}
                        className={`py-1 rounded transition-colors ${editingTarget.element === 'apex' ? 'bg-purple-600 text-white' : 'text-purple-400 hover:bg-neutral-800'}`}
                      >
                        Apex Pin
                      </button>
                      <button
                        onClick={() => onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'exit' })}
                        className={`py-1 rounded transition-colors ${editingTarget.element === 'exit' ? 'bg-orange-600 text-white' : 'text-orange-400 hover:bg-neutral-800'}`}
                      >
                        Exit Out
                      </button>
                    </div>

                    {/* Entry Controls */}
                    {editingTarget.element === 'entry' && (
                      <div className="space-y-2 pt-1">
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Entry Gate Bearing
                            <span className="text-cyan-400 font-mono">{activeTurn.entryGate.bearing}°</span>
                          </label>
                          <input 
                            type="range" min="0" max="359" value={activeTurn.entryGate.bearing}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              entryGate: { ...activeTurn.entryGate, bearing: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-cyan-500"
                          />
                        </div>
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Entry Gate Width
                            <span className="text-cyan-400 font-mono">{activeTurn.entryGate.widthMeters}m</span>
                          </label>
                          <input 
                            type="range" min="5" max="30" value={activeTurn.entryGate.widthMeters}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              entryGate: { ...activeTurn.entryGate, widthMeters: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-cyan-500"
                          />
                        </div>
                        <p className="text-[11px] text-cyan-400 italic text-center">Drag cyan Entry handle on map to relocate.</p>
                      </div>
                    )}

                    {/* Apex Details */}
                    {editingTarget.element === 'apex' && (
                      <div className="space-y-2 pt-1 text-center">
                        <div className="flex items-center justify-center gap-2 text-purple-300">
                          <Crosshair className="w-4 h-4 text-purple-400" />
                          <span className="font-semibold">Apex Curb Clipping Point</span>
                        </div>
                        <p className="text-[11px] text-neutral-400">
                          Drag the purple T{activeTurn.turnNumber} bullseye marker directly onto the inner curb apex on satellite imagery.
                        </p>
                      </div>
                    )}

                    {/* Exit Controls */}
                    {editingTarget.element === 'exit' && (
                      <div className="space-y-2 pt-1">
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Exit Gate Bearing
                            <span className="text-orange-400 font-mono">{activeTurn.exitGate.bearing}°</span>
                          </label>
                          <input 
                            type="range" min="0" max="359" value={activeTurn.exitGate.bearing}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              exitGate: { ...activeTurn.exitGate, bearing: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-orange-500"
                          />
                        </div>
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Exit Gate Width
                            <span className="text-orange-400 font-mono">{activeTurn.exitGate.widthMeters}m</span>
                          </label>
                          <input 
                            type="range" min="5" max="30" value={activeTurn.exitGate.widthMeters}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              exitGate: { ...activeTurn.exitGate, widthMeters: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-orange-500"
                          />
                        </div>
                        <p className="text-[11px] text-orange-400 italic text-center">Drag orange Exit handle on map to relocate.</p>
                      </div>
                    )}

                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: REFERENCE LINE */}
        {activeTab === 'refLine' && (
          <div className="space-y-3">
            <div className="bg-neutral-950 p-3 rounded-lg border border-neutral-800">
              <h4 className="font-bold text-neutral-300 mb-2 flex items-center gap-1.5">
                <FileCheck className="w-4 h-4 text-sky-400" />
                Active Reference Line
              </h4>
              
              {track.referenceLine ? (
                <div className="space-y-2">
                  <div className="bg-neutral-900 p-2.5 rounded border border-neutral-800 text-xs">
                    <div className="font-semibold text-sky-300">{track.referenceLine.name}</div>
                    <div className="text-[11px] text-neutral-400 mt-1 flex justify-between">
                      <span>Points: {track.referenceLine.points.length}</span>
                      <span>Created: {new Date(track.referenceLine.createdAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                  <button
                    onClick={handleDeleteReferenceLine}
                    className="w-full py-1.5 text-xs text-red-400 hover:text-red-300 hover:bg-neutral-800 rounded border border-red-500/20 transition-colors flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove Reference Line
                  </button>
                </div>
              ) : (
                <p className="text-neutral-500 text-xs py-2 text-center">
                  No reference line configured for this track. Real-time guidance and comparison vs reference are currently disabled.
                </p>
              )}
            </div>

            <div className="space-y-2">
              {/* Fastest Lap Button */}
              {fastestLap && (
                <button
                  onClick={() => handleSetLapAsReference(fastestLap)}
                  className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white p-2.5 rounded-lg font-bold transition-colors shadow-lg shadow-emerald-950/40"
                >
                  <Trophy className="w-4 h-4 text-amber-300" />
                  Use Fastest Lap as Reference (Lap {fastestLap.lapNumber} - {formatLapTime(fastestLap.lapTimeMs)})
                </button>
              )}

              {/* Selected Lap Button */}
              {selectedLap && (!fastestLap || selectedLap.lapNumber !== fastestLap.lapNumber) && (
                <button
                  onClick={() => handleSetLapAsReference(selectedLap)}
                  className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-sky-300 border border-neutral-700 p-2.5 rounded-lg font-medium transition-colors"
                >
                  <Compass className="w-4 h-4" /> Use Selected Lap {selectedLap.lapNumber} as Reference
                </button>
              )}

              {/* Trajectory Fallback Button (when no laps detected yet) */}
              {!fastestLap && !selectedLap && activeLapPoints.length > 5 && (
                <button
                  onClick={() => {
                    const refPoints: ReferencePoint[] = activeLapPoints.map(p => ({
                      lat: p.lat,
                      lng: p.lng,
                      speedKmH: p.speedKmH
                    }));
                    const refLine: ReferenceLine = {
                      id: `ref_${Date.now()}`,
                      name: 'Session Trajectory Reference',
                      createdAt: new Date().toISOString(),
                      points: refPoints
                    };
                    onChange({ ...track, referenceLine: refLine });
                    alert('Session trajectory set as reference line!');
                  }}
                  className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-sky-300 border border-neutral-700 p-2.5 rounded-lg font-medium transition-colors"
                >
                  <Compass className="w-4 h-4" /> Use Current Trajectory as Reference
                </button>
              )}

              <input
                type="file"
                accept=".json,.csv"
                ref={refFileInputRef}
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                onClick={() => refFileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 p-2.5 rounded-lg font-medium transition-colors"
              >
                <Upload className="w-4 h-4" /> Upload Reference File (.json, .csv)
              </button>
            </div>
          </div>
        )}

      </div>

      {/* Bottom Footer Actions */}
      <div className="flex gap-2 pt-3 mt-3 border-t border-neutral-800">
        <button 
          onClick={onCancel}
          className="flex-1 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-xs py-2 rounded-lg font-medium transition-colors"
        >
          Cancel
        </button>
        <button 
          onClick={onSave}
          className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs py-2 rounded-lg font-bold transition-colors shadow-lg shadow-emerald-900/30"
        >
          {isUpdating ? 'Update Track' : 'Save Track'}
        </button>
      </div>

    </div>
  );
}
