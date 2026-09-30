import React, { useEffect, useState } from 'react';
import { Calendar, ChevronDown, ChevronRight, Trash2, Edit2, X, Save, Clock, Map as MapIcon, TrendingUp, Gauge, Download } from 'lucide-react';
import * as turf from '@turf/turf';
import { formatLapTime } from '../utils/lapTimer';
import type { Lap } from '../utils/lapTimer';
import { fetchSessions, deleteSession, updateSession, getSessionExportUrl } from '../utils/api';
import type { SessionMeta } from '../utils/api';
import type { TrackPoint } from '../utils/telemetryParser';
import { getSavedTracks } from '../utils/trackManager';

interface SessionSidebarProps {
  currentTrackName: string | null;
  currentSessionId: string | null;
  laps: Lap[];
  trackPoints: TrackPoint[];
  selectedLap: number | null;
  onSelectLap: (lapNumber: number | null) => void;
  onSelectSession: (session: SessionMeta) => void;
  onClearSession: () => void;
  refreshTrigger: number;
}

export default function SessionSidebar({ 
  currentTrackName, 
  currentSessionId, 
  laps, 
  trackPoints,
  selectedLap, 
  onSelectLap, 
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
        rider_name: filterRider || undefined
      });
      setSessions(data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (confirm("Delete this session?")) {
      await deleteSession(id);
      if (id === currentSessionId) {
        onClearSession();
      }
      loadSessions();
    }
  };

  // Find fastest lap for highlighting in the expanded session
  const validLaps = laps.filter(l => l.lapTimeMs > 0);
  const bestLapMs = validLaps.length > 0 ? Math.min(...validLaps.map(l => l.lapTimeMs)) : Infinity;

  return (
    <div className="flex flex-col md:h-full bg-neutral-900 border-l border-neutral-800">
      <div className="p-3 border-b border-neutral-800 bg-neutral-950 flex flex-col gap-2 sticky top-0 z-10 shadow-md">
        <div className="flex justify-between items-center mb-1">
          <h2 className="text-sm font-bold text-white flex items-center gap-1">
            <Calendar className="w-4 h-4 text-emerald-500" />
            Sessions
          </h2>
        </div>
        <div className="flex gap-2">
          <select 
            className="bg-neutral-900 text-xs text-white p-1.5 rounded border border-neutral-700 flex-1 focus:border-emerald-500 focus:outline-none truncate"
            value={filterTrack}
            onChange={(e) => {
              setFilterTrack(e.target.value);
              if (currentSessionId && e.target.value !== currentTrackName) onClearSession();
            }}
          >
            <option value="">All Tracks</option>
            {getSavedTracks().map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
          </select>
          <select 
            className="bg-neutral-900 text-xs text-white p-1.5 rounded border border-neutral-700 flex-1 focus:border-emerald-500 focus:outline-none truncate"
            value={filterRider}
            onChange={(e) => setFilterRider(e.target.value)}
          >
            <option value="">All Riders</option>
            {config?.riders?.map((r: any) => <option key={r.id} value={r.name}>{r.name}</option>)}
          </select>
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
                        <div className="flex justify-between items-center px-4 pt-3 pb-1">
                          <span className="text-xs font-semibold text-neutral-500">LAPS ({laps.length})</span>
                          {selectedLap !== null && (
                            <button onClick={() => onSelectLap(null)} className="text-[10px] text-neutral-400 hover:text-white bg-neutral-800 px-2 py-0.5 rounded">
                              Show All
                            </button>
                          )}
                        </div>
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
                                  <span className="font-mono">{lap.maxSpeedKmH.toFixed(1)}</span>
                                </div>
                                <div className="flex items-center gap-1 text-[10px] text-neutral-500">
                                  <Gauge className="w-3 h-3" />
                                  <span className="font-mono">{lap.avgSpeedKmH.toFixed(1)}</span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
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
                  className="w-full bg-neutral-800 text-sm text-white p-2 rounded border border-neutral-700 focus:border-emerald-500 focus:outline-none"
                  value={editRider}
                  onChange={(e) => setEditRider(e.target.value)}
                >
                  <option value="">No Rider</option>
                  {config?.riders.map((r: any) => <option key={r.id} value={r.name}>{r.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Bike</label>
                <select 
                  className="w-full bg-neutral-800 text-sm text-white p-2 rounded border border-neutral-700 focus:border-emerald-500 focus:outline-none"
                  value={editBike}
                  onChange={(e) => setEditBike(e.target.value)}
                >
                  <option value="">No Bike</option>
                  {config?.bikes.map((b: any) => <option key={b.id} value={b.name}>{b.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Notes</label>
                <textarea 
                  className="w-full bg-neutral-800 text-sm text-white p-2 rounded border border-neutral-700 focus:border-emerald-500 focus:outline-none resize-none h-24"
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
