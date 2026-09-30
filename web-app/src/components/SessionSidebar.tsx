import React, { useEffect, useState } from 'react';
import { Calendar, ChevronDown, ChevronRight, Trash2, Edit2, X, Save, Clock, Map as MapIcon, TrendingUp, Gauge, Download, Route, Crosshair, AlertCircle } from 'lucide-react';
import * as turf from '@turf/turf';
import { formatLapTime, formatSectorTime, calculateTheoreticalBest } from '../utils/lapTimer';
import type { Lap } from '../utils/lapTimer';
import { fetchSessions, deleteSession, updateSession, getSessionExportUrl } from '../utils/api';
import type { SessionMeta } from '../utils/api';
import type { TrackPoint } from '../utils/telemetryParser';
import type { SavedTrack } from '../utils/trackManager';
import type { TurnMetric } from '../utils/turnAnalyzer';

interface SessionSidebarProps {
  currentTrackName: string | null;
  currentTrack?: SavedTrack | null;
  currentSessionId: string | null;
  laps: Lap[];
  trackPoints: TrackPoint[];
  selectedLap: number | null;
  turnMetrics?: TurnMetric[];
  selectedTurnId?: string | null;
  onSelectLap: (lapNumber: number | null) => void;
  onSelectTurn?: (turnId: string | null) => void;
  onSelectSession: (session: SessionMeta) => void;
  onClearSession: () => void;
  refreshTrigger: number;
}

export default function SessionSidebar({ 
  currentTrackName, 
  currentTrack,
  currentSessionId, 
  laps, 
  trackPoints,
  selectedLap, 
  turnMetrics = [],
  selectedTurnId,
  onSelectLap, 
  onSelectTurn,
  onSelectSession,
  onClearSession,
  refreshTrigger
}: SessionSidebarProps) {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [config, setConfig] = useState<any>(null);
  
  const [editingSession, setEditingSession] = useState<SessionMeta | null>(null);
  const [editRider, setEditRider] = useState("");
  const [editBike, setEditBike] = useState("");
  const [editNotes, setEditNotes] = useState("");
  
  const [filterTrack, setFilterTrack] = useState<string>("");
  const [filterRider, setFilterRider] = useState<string>("");

  // Sub-tabs for expanded telemetry analysis
  const [telemetrySubTab, setTelemetrySubTab] = useState<'laps' | 'sectors' | 'turns'>('laps');

  useEffect(() => {
    fetch('/api/config').then(r => r.json()).then(setConfig).catch(() => {});
  }, []);

  useEffect(() => {
    if (currentTrackName) {
      setFilterTrack(currentTrackName);
    }
  }, [currentTrackName]);

  useEffect(() => {
    loadSessions();
  }, [filterTrack, filterRider, refreshTrigger]);

  const loadSessions = async () => {
    setLoading(true);
    try {
      const data = await fetchSessions({
        track_name: filterTrack || undefined,
        rider_name: filterRider || undefined,
      });
      setSessions(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("Are you sure you want to delete this session?")) return;

    try {
      await deleteSession(id);
      if (currentSessionId === id) {
        onClearSession();
      }
      loadSessions();
    } catch (err) {
      alert("Failed to delete session.");
    }
  };

  const validLaps = laps.filter(l => l.lapTimeMs > 0);
  const bestLapMs = validLaps.length > 0 
    ? Math.min(...validLaps.map(l => l.lapTimeMs)) 
    : Infinity;

  // Sector timing metrics
  const numSectors = currentTrack?.sectors ? currentTrack.sectors.length + 1 : 0;
  const theoreticalBest = calculateTheoreticalBest(laps, numSectors);

  return (
    <div className="flex flex-col h-full bg-neutral-900 border-l border-neutral-800 text-white">
      
      {/* Header & Filter Controls */}
      <div className="p-3 border-b border-neutral-800 bg-neutral-950 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-neutral-500" />
            Sessions History
          </span>
          <span className="text-[11px] text-neutral-500 font-mono">{sessions.length} total</span>
        </div>

        <div className="flex gap-2 text-xs">
          <input 
            type="text"
            placeholder="Filter track..."
            value={filterTrack}
            onChange={(e) => setFilterTrack(e.target.value)}
            className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-2 py-1 text-neutral-300 placeholder-neutral-600 focus:outline-none focus:border-neutral-700"
          />
          <input 
            type="text"
            placeholder="Filter rider..."
            value={filterRider}
            onChange={(e) => setFilterRider(e.target.value)}
            className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-2 py-1 text-neutral-300 placeholder-neutral-600 focus:outline-none focus:border-neutral-700"
          />
        </div>
        {loading && <div className="text-xs text-neutral-500 text-center">Loading...</div>}
      </div>

      <div className="flex-1 overflow-y-visible md:overflow-y-auto">
        {sessions.length === 0 && !loading ? (
          <div className="p-8 text-center text-neutral-500 text-sm">
            No sessions found matching filters.
          </div>
        ) : (
          sessions.map(session => {
            const isExpanded = session.id === currentSessionId;
            
            return (
              <div key={session.id} className="border-b border-neutral-800">
                {/* Session Header */}
                <div 
                  className={`p-3 flex items-center justify-between cursor-pointer hover:bg-neutral-800 transition-colors ${isExpanded ? 'bg-neutral-800/50 border-l-4 border-emerald-500' : 'border-l-4 border-transparent'}`}
                  onClick={() => {
                    if (!isExpanded) {
                      onSelectSession(session);
                    }
                  }}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 text-sm text-white font-medium mb-1">
                      {isExpanded ? <ChevronDown className="w-4 h-4 text-emerald-500" /> : <ChevronRight className="w-4 h-4 text-neutral-500" />}
                      {(() => {
                        const d = new Date(session.start_time);
                        const pad = (n: number) => n.toString().padStart(2, '0');
                        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
                      })()}
                    </div>
                    <div className="text-xs text-neutral-400 pl-6 flex flex-wrap gap-3 items-center">
                      <span>🏍️ {session.rider_name || 'No Rider'}</span>
                      {session.best_lap_time && <span className="text-emerald-400 font-medium">⏱️ {(session.best_lap_time / 1000).toFixed(2)}s</span>}
                      
                      {isExpanded && (
                        <>
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {(() => {
                              const ms = new Date(session.end_time).getTime() - new Date(session.start_time).getTime();
                              const mins = Math.floor(ms / 60000);
                              const secs = Math.floor((ms % 60000) / 1000);
                              return `${mins}m ${secs}s`;
                            })()}
                          </span>
                          {trackPoints.length > 1 && (
                            <span className="flex items-center gap-1">
                              <MapIcon className="w-3 h-3" />
                              {(() => {
                                const pts = trackPoints.filter(p => p.lng && p.lat).map(p => [p.lng, p.lat]);
                                if (pts.length < 2) return "0 km";
                                const line = turf.lineString(pts);
                                return `${turf.length(line, { units: 'kilometers' }).toFixed(1)} km`;
                              })()}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <button 
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingSession(session);
                      setEditRider(session.rider_name || "");
                      setEditBike(session.bike_name || "");
                      setEditNotes(session.notes || "");
                    }} 
                    className="p-2 text-neutral-500 hover:text-white hover:bg-neutral-700 rounded transition-colors"
                    title="Edit Session"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                </div>

                {/* Expanded Laps Area */}
                {isExpanded && (
                  <div className="bg-neutral-950/50 border-t border-neutral-800/50 pb-2 flex flex-col">

                    {session.notes && (
                      <div className="px-4 py-3 border-b border-neutral-800/50">
                        <span className="text-xs font-semibold text-neutral-500 uppercase">Notes</span>
                        <p className="text-sm text-neutral-300 mt-1 whitespace-pre-wrap">{session.notes}</p>
                      </div>
                    )}
                    
                    {laps.length === 0 ? (
                      <div className="p-4 text-center text-xs text-neutral-500">No laps detected in this session.</div>
                    ) : (
                      <div className="flex flex-col">
                        
                        {/* Sub-tab Navigation */}
                        <div className="flex border-b border-neutral-800 bg-neutral-900/60 text-xs font-medium">
                          <button
                            onClick={() => setTelemetrySubTab('laps')}
                            className={`flex-1 py-2 text-center transition-colors ${telemetrySubTab === 'laps' ? 'text-emerald-400 border-b-2 border-emerald-400 font-bold bg-neutral-900' : 'text-neutral-400 hover:text-white'}`}
                          >
                            Laps ({laps.length})
                          </button>
                          <button
                            onClick={() => setTelemetrySubTab('sectors')}
                            className={`flex-1 py-2 text-center transition-colors ${telemetrySubTab === 'sectors' ? 'text-amber-400 border-b-2 border-amber-400 font-bold bg-neutral-900' : 'text-neutral-400 hover:text-white'}`}
                          >
                            Sectors
                          </button>
                          <button
                            onClick={() => setTelemetrySubTab('turns')}
                            className={`flex-1 py-2 text-center transition-colors ${telemetrySubTab === 'turns' ? 'text-purple-400 border-b-2 border-purple-400 font-bold bg-neutral-900' : 'text-neutral-400 hover:text-white'}`}
                          >
                            Turns
                          </button>
                        </div>

                        {/* Top bar with Show All option */}
                        <div className="flex justify-between items-center px-4 pt-2 pb-1">
                          <span className="text-[11px] font-semibold text-neutral-500 uppercase">
                            {telemetrySubTab === 'laps' && 'Lap Summary'}
                            {telemetrySubTab === 'sectors' && 'Sector Splits'}
                            {telemetrySubTab === 'turns' && (selectedLap ? `Lap ${selectedLap} Corners` : 'Corners Analysis')}
                          </span>
                          {selectedLap !== null && (
                            <button onClick={() => onSelectLap(null)} className="text-[10px] text-neutral-400 hover:text-white bg-neutral-800 px-2 py-0.5 rounded">
                              Show All Laps
                            </button>
                          )}
                        </div>

                        {/* SUB-VIEW 1: LAPS */}
                        {telemetrySubTab === 'laps' && (
                          <div className="divide-y divide-neutral-900">
                            {laps.map(lap => {
                              const isSelected = selectedLap === lap.lapNumber;
                              const isBestLap = lap.lapTimeMs === bestLapMs;
                              
                              return (
                                <div 
                                  key={lap.lapNumber}
                                  onClick={() => onSelectLap(isSelected ? null : lap.lapNumber)}
                                  className={`px-4 py-2 cursor-pointer transition-colors border-l-2 ${isSelected ? 'bg-red-900/20 border-red-500' : 'hover:bg-neutral-800/50 border-transparent'}`}
                                >
                                  <div className="flex justify-between items-baseline mb-1">
                                    <div className="flex items-center gap-2">
                                      <span className="text-xs font-medium text-neutral-400">LAP {lap.lapNumber}</span>
                                      {isBestLap && <span className="px-1.5 py-0.5 text-[9px] font-bold text-emerald-900 bg-emerald-500 rounded">BEST</span>}
                                    </div>
                                    <div className={`text-sm font-mono font-bold ${isBestLap ? 'text-emerald-400' : 'text-neutral-200'}`}>
                                      {formatLapTime(lap.lapTimeMs)}
                                    </div>
                                  </div>
                                  
                                  <div className="flex gap-4">
                                    <div className="flex items-center gap-1 text-[10px] text-neutral-500">
                                      <TrendingUp className="w-3 h-3" />
                                      <span className="font-mono">{lap.maxSpeedKmH.toFixed(1)} km/h</span>
                                    </div>
                                    <div className="flex items-center gap-1 text-[10px] text-neutral-500">
                                      <Gauge className="w-3 h-3" />
                                      <span className="font-mono">{lap.avgSpeedKmH.toFixed(1)} km/h</span>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* SUB-VIEW 2: SECTORS */}
                        {telemetrySubTab === 'sectors' && (
                          <div className="p-2 space-y-2">
                            {/* Theoretical Best Banner */}
                            {theoreticalBest && (
                              <div className="bg-amber-950/30 border border-amber-500/30 rounded p-2.5 text-xs">
                                <div className="text-[10px] text-amber-400 font-semibold uppercase tracking-wider">Theoretical Best Lap</div>
                                <div className="text-lg font-mono font-bold text-amber-300 mt-0.5">
                                  {formatLapTime(theoreticalBest.optimalLapTimeMs)}
                                </div>
                                <div className="flex gap-2 text-[10px] text-neutral-400 mt-1">
                                  {theoreticalBest.bestSectorsMs.map((sTime, idx) => (
                                    <span key={idx} className="bg-amber-900/40 px-1.5 py-0.5 rounded text-amber-200 font-mono">
                                      S{idx + 1}: {formatSectorTime(sTime)}s
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Sector Splits Table */}
                            {numSectors <= 1 ? (
                              <div className="text-center py-4 text-xs text-neutral-500">
                                No sector splits configured for this track. Use Track Editor to add split gates.
                              </div>
                            ) : (
                              <div className="space-y-1.5">
                                {laps.map(lap => {
                                  const isSelected = selectedLap === lap.lapNumber;
                                  return (
                                    <div 
                                      key={lap.lapNumber}
                                      onClick={() => onSelectLap(isSelected ? null : lap.lapNumber)}
                                      className={`p-2 rounded border cursor-pointer text-xs transition-colors ${isSelected ? 'bg-amber-950/20 border-amber-500' : 'bg-neutral-900/60 border-neutral-800 hover:border-neutral-700'}`}
                                    >
                                      <div className="flex justify-between items-center mb-1">
                                        <span className="font-semibold text-neutral-300">Lap {lap.lapNumber}</span>
                                        <span className="font-mono text-neutral-200">{formatLapTime(lap.lapTimeMs)}</span>
                                      </div>
                                      <div className="grid grid-cols-3 gap-1">
                                        {lap.sectorTimesMs.map((sTime, sIdx) => {
                                          const isBestSector = theoreticalBest?.bestSectorsMs[sIdx] === sTime && sTime !== null;
                                          return (
                                            <div key={sIdx} className={`p-1 rounded text-center font-mono text-[10px] ${isBestSector ? 'bg-purple-900/50 text-purple-300 font-bold border border-purple-500/40' : 'bg-neutral-950 text-neutral-400'}`}>
                                              <div className="text-[9px] text-neutral-500">S{sIdx + 1}</div>
                                              <div>{formatSectorTime(sTime)}s</div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {/* SUB-VIEW 3: TURNS */}
                        {telemetrySubTab === 'turns' && (
                          <div className="p-2 space-y-2">
                            {(!currentTrack?.turns || currentTrack.turns.length === 0) ? (
                              <div className="text-center py-6 text-xs text-neutral-500">
                                <Route className="w-6 h-6 mx-auto mb-2 opacity-30 text-purple-400" />
                                <p>No turns configured for this track.</p>
                                <p className="text-[10px] mt-1 text-neutral-600">Open Track Editor to define corner numbers, apexes, and gates.</p>
                              </div>
                            ) : turnMetrics.length === 0 ? (
                              <div className="text-center py-6 text-xs text-neutral-500">
                                <p>No corner telemetry recorded for selected lap.</p>
                                <p className="text-[10px] mt-1">Select a lap from the list to analyze its cornering.</p>
                              </div>
                            ) : (
                              <div className="space-y-2">
                                {turnMetrics.map(tm => {
                                  const isTurnSelected = selectedTurnId === tm.turnId;
                                  return (
                                    <div
                                      key={tm.turnId}
                                      onClick={() => onSelectTurn && onSelectTurn(isTurnSelected ? null : tm.turnId)}
                                      className={`p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${isTurnSelected ? 'bg-purple-950/30 border-purple-500' : 'bg-neutral-900/60 border-neutral-800 hover:border-neutral-700'}`}
                                    >
                                      {/* Turn Header */}
                                      <div className="flex items-center justify-between mb-2">
                                        <div className="flex items-center gap-1.5">
                                          <span className="font-bold text-purple-300">T{tm.turnNumber}</span>
                                          <span className="text-[11px] text-neutral-300 truncate max-w-[130px]">{tm.name}</span>
                                          <span className={`text-[9px] px-1 py-0.2 rounded font-bold ${tm.direction === 'left' ? 'bg-blue-900/60 text-blue-300' : 'bg-orange-900/60 text-orange-300'}`}>
                                            {tm.direction === 'left' ? 'LEFT' : 'RIGHT'}
                                          </span>
                                        </div>

                                        {/* Apex Timing Badge */}
                                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded uppercase ${
                                          tm.apexType === 'mid' ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/30' :
                                          tm.apexType === 'early' ? 'bg-amber-950 text-amber-300 border border-amber-500/30' :
                                          'bg-blue-950 text-blue-300 border border-blue-500/30'
                                        }`}>
                                          {tm.apexType} apex
                                        </span>
                                      </div>

                                      {/* Speeds Grid */}
                                      <div className="grid grid-cols-3 gap-1 bg-neutral-950 p-1.5 rounded border border-neutral-800 text-center font-mono">
                                        <div>
                                          <div className="text-[9px] text-cyan-400">Entry</div>
                                          <div className="font-bold text-white">{tm.entrySpeedKmH.toFixed(1)}</div>
                                          {tm.deltaEntrySpeedKmH !== undefined && (
                                            <div className={`text-[8px] ${tm.deltaEntrySpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                              {tm.deltaEntrySpeedKmH >= 0 ? `+${tm.deltaEntrySpeedKmH.toFixed(1)}` : tm.deltaEntrySpeedKmH.toFixed(1)}
                                            </div>
                                          )}
                                        </div>
                                        <div>
                                          <div className="text-[9px] text-purple-400">Lowest (Apex)</div>
                                          <div className="font-bold text-white">{tm.minSpeedKmH.toFixed(1)}</div>
                                          {tm.deltaMinSpeedKmH !== undefined && (
                                            <div className={`text-[8px] ${tm.deltaMinSpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                              {tm.deltaMinSpeedKmH >= 0 ? `+${tm.deltaMinSpeedKmH.toFixed(1)}` : tm.deltaMinSpeedKmH.toFixed(1)}
                                            </div>
                                          )}
                                        </div>
                                        <div>
                                          <div className="text-[9px] text-orange-400">Exit</div>
                                          <div className="font-bold text-white">{tm.exitSpeedKmH.toFixed(1)}</div>
                                          {tm.deltaExitSpeedKmH !== undefined && (
                                            <div className={`text-[8px] ${tm.deltaExitSpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                              {tm.deltaExitSpeedKmH >= 0 ? `+${tm.deltaExitSpeedKmH.toFixed(1)}` : tm.deltaExitSpeedKmH.toFixed(1)}
                                            </div>
                                          )}
                                        </div>
                                      </div>

                                      {/* Apex Distance */}
                                      <div className="flex justify-between items-center mt-2 text-[11px] text-neutral-400">
                                        <span className="flex items-center gap-1">
                                          <Crosshair className="w-3 h-3 text-purple-400" />
                                          Apex Curb Dist:
                                        </span>
                                        <span className="font-mono text-neutral-200 font-semibold">
                                          {tm.apexDistanceMeters.toFixed(1)} m
                                        </span>
                                      </div>

                                      {/* Guidance Alerts (If Reference Line Active) */}
                                      {tm.guidanceAlerts && tm.guidanceAlerts.length > 0 && (
                                        <div className="mt-2 pt-1.5 border-t border-neutral-800 space-y-1">
                                          {tm.guidanceAlerts.map((alert, aIdx) => (
                                            <div key={aIdx} className="flex items-center gap-1 text-[10px] text-amber-300 bg-amber-950/20 px-1.5 py-0.5 rounded">
                                              <AlertCircle className="w-3 h-3 flex-shrink-0 text-amber-400" />
                                              <span>{alert}</span>
                                            </div>
                                          ))}
                                        </div>
                                      )}

                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}

                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Edit Session Modal */}
      {editingSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-neutral-800 bg-neutral-950">
              <h2 className="text-lg font-bold text-white">Edit Session</h2>
              <button onClick={() => setEditingSession(null)} className="text-neutral-400 hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Rider</label>
                <select 
                  value={editRider} 
                  onChange={(e) => setEditRider(e.target.value)}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                >
                  <option value="">None</option>
                  {(config?.riders || []).map((r: any) => (
                    <option key={r.id} value={r.name}>{r.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Bike</label>
                <select 
                  value={editBike} 
                  onChange={(e) => setEditBike(e.target.value)}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                >
                  <option value="">None</option>
                  {(config?.bikes || []).map((b: any) => (
                    <option key={b.id} value={b.name}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Notes</label>
                <textarea 
                  rows={3}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="e.g., Tire pressures, suspension settings, weather..."
                />
              </div>

              <div className="pt-3 border-t border-neutral-800">
                <label className="block text-xs font-medium text-neutral-400 mb-2">Export Telemetry</label>
                <div className="flex gap-2">
                  <a
                    href={getSessionExportUrl(editingSession.id, 'vbo')}
                    download
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-400 bg-neutral-800 hover:bg-neutral-700 hover:text-emerald-300 rounded border border-neutral-700 transition-colors"
                    title="Download standardized Racelogic VBO format"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download VBO
                  </a>
                  <a
                    href={getSessionExportUrl(editingSession.id, 'raw')}
                    download
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 hover:text-white rounded border border-neutral-700 transition-colors"
                    title="Download original raw file"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Raw
                  </a>
                </div>
              </div>
            </div>
            <div className="p-4 border-t border-neutral-800 bg-neutral-950 flex justify-between items-center">
              <button 
                onClick={(e) => {
                  setEditingSession(null);
                  handleDelete(editingSession.id, e);
                }}
                className="flex items-center gap-1 text-sm text-red-400 hover:text-red-300 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Delete
              </button>
              <div className="flex gap-2">
                <button 
                  onClick={() => setEditingSession(null)}
                  className="px-4 py-2 text-sm font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={async () => {
                    await updateSession(editingSession.id, { 
                      rider_name: editRider || null, 
                      bike_name: editBike || null,
                      notes: editNotes || null
                    });
                    setEditingSession(null);
                    loadSessions();
                  }}
                  className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors flex items-center gap-2"
                >
                  <Save className="w-4 h-4" />
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
