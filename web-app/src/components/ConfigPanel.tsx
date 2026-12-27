import { useState, useEffect, useRef } from 'react';
import { Edit2, Trash2, MapPin, Check, Plus, Palette, Timer, Sliders, Eye, Download, Upload, X, Save, Crosshair } from 'lucide-react';
import { getSavedTracks, fetchRemoteTracks, deleteTrack, editTrack, saveTrack, exportTrackToFile, parseTrackFile } from '../utils/trackManager';
import { API_BASE } from '../utils/api';
import type { SavedTrack } from '../utils/trackManager';
import type { DisplayOptions } from '../utils/displayOptions';

interface ConfigPanelProps {
  onSelectTrack?: (track: SavedTrack) => void;
  onEditTrack?: (track: SavedTrack) => void;
  onCreateTrack?: () => void;
  onConfigUpdated?: () => void;
  displayOptions?: DisplayOptions;
  onUpdateDisplayOptions?: (patch: Partial<DisplayOptions>) => void;
  lapsByColor?: boolean;
  onToggleLapsByColor?: (enabled: boolean) => void;
  removePitTime?: boolean;
  onToggleRemovePitTime?: (enabled: boolean) => void;
  minMovingSpeedKmH?: number;
  onChangeMinMovingSpeed?: (speed: number) => void;
}

export default function ConfigPanel({ 
  onSelectTrack, 
  onEditTrack, 
  onCreateTrack,
  onConfigUpdated,
  displayOptions,
  onUpdateDisplayOptions,
  lapsByColor,
  onToggleLapsByColor,
  removePitTime = true,
  onToggleRemovePitTime,
  minMovingSpeedKmH = 10,
  onChangeMinMovingSpeed
}: ConfigPanelProps) {
  const [activeTab, setActiveTab] = useState<'tracks' | 'riders' | 'bikes' | 'display'>('tracks');
  
  // Tracks state
  const [tracks, setTracks] = useState<SavedTrack[]>(getSavedTracks());

  useEffect(() => {
    fetchRemoteTracks().then(setTracks);
  }, []);

  // Config state
  const [riders, setRiders] = useState<{id: string, name: string, isDefault: boolean}[]>([]);
  const [bikes, setBikes] = useState<{id: string, name: string, isDefault: boolean}[]>([]);

  // Modal state for adding/editing rider or bike
  const [editingEntity, setEditingEntity] = useState<{
    type: 'rider' | 'bike';
    mode: 'add' | 'edit';
    id: string;
    name: string;
    isDefault: boolean;
  } | null>(null);

  useEffect(() => {
    fetch(`${API_BASE}/config`)
      .then(r => {
        if (!r.ok) throw new Error('API not ready');
        return r.json();
      })
      .then(data => {
        setRiders(data.riders || []);
        setBikes(data.bikes || []);
      })
      .catch(() => {
        // Fallback to local storage if backend isn't running yet
        const local = localStorage.getItem('r9_config');
        if (local) {
          const parsed = JSON.parse(local);
          setRiders(parsed.riders || []);
          setBikes(parsed.bikes || []);
        }
      });
  }, []);

  const saveConfig = async (newRiders: any[], newBikes: any[]) => {
    setRiders(newRiders);
    setBikes(newBikes);
    localStorage.setItem('r9_config', JSON.stringify({ riders: newRiders, bikes: newBikes }));
    try {
      const res = await fetch(`${API_BASE}/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riders: newRiders, bikes: newBikes })
      });
      if (!res.ok) throw new Error('API not ready');
      await fetchRemoteTracks().then(setTracks).catch(() => {});
      onConfigUpdated?.();
    } catch (e) {
      onConfigUpdated?.();
    }
  };

  const handleAddRider = () => {
    setEditingEntity({
      type: 'rider',
      mode: 'add',
      id: Date.now().toString(),
      name: '',
      isDefault: riders.length === 0,
    });
  };

  const handleEditRider = (rider: { id: string; name: string; isDefault: boolean }) => {
    setEditingEntity({
      type: 'rider',
      mode: 'edit',
      id: rider.id,
      name: rider.name,
      isDefault: !!rider.isDefault,
    });
  };

  const handleAddBike = () => {
    setEditingEntity({
      type: 'bike',
      mode: 'add',
      id: Date.now().toString(),
      name: '',
      isDefault: bikes.length === 0,
    });
  };

  const handleEditBike = (bike: { id: string; name: string; isDefault: boolean }) => {
    setEditingEntity({
      type: 'bike',
      mode: 'edit',
      id: bike.id,
      name: bike.name,
      isDefault: !!bike.isDefault,
    });
  };

  const handleSaveEditingEntity = () => {
    if (!editingEntity) return;
    const trimmedName = editingEntity.name.trim();
    if (!trimmedName) {
      alert(`Please enter a valid ${editingEntity.type} name.`);
      return;
    }

    if (editingEntity.type === 'rider') {
      let updatedRiders: { id: string; name: string; isDefault: boolean }[];
      if (editingEntity.mode === 'add') {
        const newItem = { id: editingEntity.id, name: trimmedName, isDefault: editingEntity.isDefault };
        updatedRiders = editingEntity.isDefault
          ? [...riders.map(r => ({ ...r, isDefault: false })), newItem]
          : [...riders, newItem];
      } else {
        updatedRiders = riders.map(r => {
          if (r.id === editingEntity.id) {
            return { ...r, name: trimmedName, isDefault: editingEntity.isDefault };
          }
          return editingEntity.isDefault ? { ...r, isDefault: false } : r;
        });
      }
      saveConfig(updatedRiders, bikes);
    } else {
      let updatedBikes: { id: string; name: string; isDefault: boolean }[];
      if (editingEntity.mode === 'add') {
        const newItem = { id: editingEntity.id, name: trimmedName, isDefault: editingEntity.isDefault };
        updatedBikes = editingEntity.isDefault
          ? [...bikes.map(b => ({ ...b, isDefault: false })), newItem]
          : [...bikes, newItem];
      } else {
        updatedBikes = bikes.map(b => {
          if (b.id === editingEntity.id) {
            return { ...b, name: trimmedName, isDefault: editingEntity.isDefault };
          }
          return editingEntity.isDefault ? { ...b, isDefault: false } : b;
        });
      }
      saveConfig(riders, updatedBikes);
    }

    setEditingEntity(null);
  };

  const setDefaultRider = (id: string) => {
    saveConfig(riders.map(r => ({ ...r, isDefault: r.id === id })), bikes);
  };

  const setDefaultBike = (id: string) => {
    saveConfig(riders, bikes.map(b => ({ ...b, isDefault: b.id === id })));
  };

  const deleteRider = (id: string) => {
    const target = riders.find(r => r.id === id);
    if (target && !confirm(`Are you sure you want to delete rider "${target.name}"?`)) return;
    saveConfig(riders.filter(r => r.id !== id), bikes);
  };

  const deleteBike = (id: string) => {
    const target = bikes.find(b => b.id === id);
    if (target && !confirm(`Are you sure you want to delete bike "${target.name}"?`)) return;
    saveConfig(riders, bikes.filter(b => b.id !== id));
  };

  const handleDeleteTrack = (id: string, name: string) => {
    if (confirm(`Are you sure you want to delete "${name}"?`)) {
      deleteTrack(id);
      setTracks(getSavedTracks());
    }
  };

  const handleRenameTrack = (track: SavedTrack) => {
    const newName = prompt("Enter new name for this track:", track.name);
    if (newName && newName.trim() !== "") {
      editTrack({ ...track, name: newName.trim() });
      setTracks(getSavedTracks());
    }
  };

  const importInputRef = useRef<HTMLInputElement>(null);

  const handleImportTrack = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-importing the same file
    if (!file) return;

    try {
      const imported = await parseTrackFile(file);
      const existing = getSavedTracks().find(
        t => t.id === imported.id || t.name.trim().toLowerCase() === imported.name.trim().toLowerCase()
      );

      if (existing) {
        const overwrite = confirm(
          `A track named "${existing.name}" already exists.\n\n` +
          `OK = overwrite the existing track\nCancel = import as a new copy`
        );
        if (overwrite) {
          editTrack({ ...imported, id: existing.id });
        } else {
          const { id: _ignored, ...rest } = imported;
          saveTrack({ ...rest, name: `${imported.name} (imported)` });
        }
      } else {
        editTrack(imported);
      }

      setTracks(getSavedTracks());
      alert(`Track "${imported.name}" imported successfully.`);
    } catch (err) {
      alert(`Failed to import track: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="flex flex-col h-full bg-neutral-950 p-4 md:p-6 max-w-4xl mx-auto w-full">
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl shadow-lg flex flex-col flex-1 overflow-hidden min-h-0">
        <div className="flex items-center justify-between p-4 border-b border-neutral-800 bg-neutral-900">
          <h2 className="text-xl font-bold text-white">Configuration</h2>
        </div>

        <div className="flex border-b border-neutral-800 bg-neutral-900">
          <button 
            className={`flex-1 py-3 text-sm font-medium ${activeTab === 'tracks' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-neutral-400 hover:text-white'}`}
            onClick={() => setActiveTab('tracks')}
          >
            Manage Tracks
          </button>
          <button 
            className={`flex-1 py-3 text-sm font-medium ${activeTab === 'riders' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-neutral-400 hover:text-white'}`}
            onClick={() => setActiveTab('riders')}
          >
            Manage Riders
          </button>
          <button 
            className={`flex-1 py-3 text-sm font-medium ${activeTab === 'bikes' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-neutral-400 hover:text-white'}`}
            onClick={() => setActiveTab('bikes')}
          >
            Manage Bikes
          </button>
          <button 
            className={`flex-1 py-3 text-sm font-medium ${activeTab === 'display' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-neutral-400 hover:text-white'}`}
            onClick={() => setActiveTab('display')}
          >
            Display Options
          </button>
        </div>
        
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {activeTab === 'tracks' && (
            <>
              <div className="flex gap-2 mb-2">
                {onCreateTrack && (
                  <button 
                    onClick={onCreateTrack} 
                    className="flex-1 flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-emerald-400 p-3 rounded-lg border border-neutral-700 transition-colors font-medium text-xs sm:text-sm"
                  >
                    <Plus className="w-4 h-4" /> Create New Track
                  </button>
                )}
                <button 
                  onClick={() => importInputRef.current?.click()} 
                  title="Import a track definition (.track.json)"
                  className="flex-1 flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-sky-400 p-3 rounded-lg border border-neutral-700 transition-colors font-medium text-xs sm:text-sm"
                >
                  <Upload className="w-4 h-4" /> Import Track
                </button>
                <input 
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={handleImportTrack}
                />
              </div>
              {tracks.length === 0 ? (
                <p className="text-center text-neutral-500 py-8">No saved tracks found.</p>
              ) : (
                tracks.map(track => (
                  <div key={track.id} className="flex items-center justify-between bg-neutral-800/50 border border-neutral-700/50 p-3 rounded-lg hover:border-neutral-600 transition-colors">
                    <div 
                      className="flex-1 cursor-pointer" 
                      onClick={() => {
                        if (onSelectTrack) {
                          onSelectTrack(track);
                        }
                      }}
                    >
                      <h3 className="text-sm font-bold text-white">{track.name}</h3>
                      <p className="text-xs text-neutral-400 mt-1 flex gap-2">
                        <span>{(track.sectors || []).length > 0 ? (track.sectors || []).length + 1 : 1} Sectors</span>
                        <span>•</span>
                        <span>{(track.turns || []).length} Turns</span>
                        {track.referenceLine && (
                          <>
                            <span>•</span>
                            <span className="text-sky-400 font-medium">Ref Line</span>
                          </>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button 
                        onClick={() => handleRenameTrack(track)}
                        title="Rename Track"
                        className="p-2 text-neutral-400 hover:text-white hover:bg-neutral-700 rounded transition-colors"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => {
                          if (onEditTrack) {
                            onEditTrack(track);
                          }
                        }}
                        title="Edit Map / Gate"
                        className="p-2 text-neutral-400 hover:text-emerald-400 hover:bg-emerald-400/10 rounded transition-colors"
                      >
                        <MapPin className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => exportTrackToFile(track)}
                        title="Export Track Definition (JSON)"
                        className="p-2 text-neutral-400 hover:text-sky-400 hover:bg-sky-400/10 rounded transition-colors"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => handleDeleteTrack(track.id, track.name)}
                        title="Delete Track"
                        className="p-2 text-neutral-400 hover:text-red-500 hover:bg-red-500/10 rounded transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </>
          )}

          {activeTab === 'riders' && (
            <>
              <button onClick={handleAddRider} className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-white p-3 rounded-lg border border-neutral-700 transition-colors mb-4">
                <Plus className="w-4 h-4" /> Add Rider
              </button>
              {riders.map(rider => (
                <div key={rider.id} className="flex items-center justify-between bg-neutral-800/50 border border-neutral-700/50 p-3 rounded-lg">
                  <div className="flex items-center gap-3">
                    <button 
                      onClick={() => setDefaultRider(rider.id)}
                      className={`p-1.5 rounded-full ${rider.isDefault ? 'bg-emerald-500 text-white' : 'bg-neutral-700 text-neutral-500 hover:text-white'}`}
                      title={rider.isDefault ? "Default Rider" : "Set as Default"}
                    >
                      <Check className="w-4 h-4" />
                    </button>
                    <div>
                      <span className="font-medium text-white">{rider.name}</span>
                      {rider.isDefault && (
                        <span className="ml-2 px-1.5 py-0.5 text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded uppercase">
                          Default
                        </span>
                      )}
                      <span className="ml-2 text-[10px] font-mono text-neutral-500">ID: {rider.id}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button 
                      onClick={() => handleEditRider(rider)} 
                      title="Edit Rider (name & default status)"
                      className="p-2 text-neutral-400 hover:text-white transition-colors rounded hover:bg-neutral-700"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button 
                      onClick={() => deleteRider(rider.id)} 
                      title="Delete Rider"
                      className="p-2 text-neutral-400 hover:text-red-500 transition-colors rounded hover:bg-neutral-700"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}

          {activeTab === 'bikes' && (
            <>
              <button onClick={handleAddBike} className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-white p-3 rounded-lg border border-neutral-700 transition-colors mb-4">
                <Plus className="w-4 h-4" /> Add Bike
              </button>
              {bikes.map(bike => (
                <div key={bike.id} className="flex items-center justify-between bg-neutral-800/50 border border-neutral-700/50 p-3 rounded-lg">
                  <div className="flex items-center gap-3">
                    <button 
                      onClick={() => setDefaultBike(bike.id)}
                      className={`p-1.5 rounded-full ${bike.isDefault ? 'bg-emerald-500 text-white' : 'bg-neutral-700 text-neutral-500 hover:text-white'}`}
                      title={bike.isDefault ? "Default Bike" : "Set as Default"}
                    >
                      <Check className="w-4 h-4" />
                    </button>
                    <div>
                      <span className="font-medium text-white">{bike.name}</span>
                      {bike.isDefault && (
                        <span className="ml-2 px-1.5 py-0.5 text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded uppercase">
                          Default
                        </span>
                      )}
                      <span className="ml-2 text-[10px] font-mono text-neutral-500">ID: {bike.id}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button 
                      onClick={() => handleEditBike(bike)} 
                      title="Edit Bike (name & default status)"
                      className="p-2 text-neutral-400 hover:text-white transition-colors rounded hover:bg-neutral-700"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button 
                      onClick={() => deleteBike(bike.id)} 
                      title="Delete Bike"
                      className="p-2 text-neutral-400 hover:text-red-500 transition-colors rounded hover:bg-neutral-700"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}

          {activeTab === 'display' && (() => {
            const lapsColorEnabled = displayOptions ? displayOptions.lapsByColor : !!lapsByColor;
            const pitTimeEnabled = displayOptions ? displayOptions.removePitTime : (removePitTime ?? true);
            const minSpeed = displayOptions ? displayOptions.minMovingSpeedKmH : (minMovingSpeedKmH ?? 10);
            const currentLineWidth = displayOptions ? displayOptions.lineWidth : 4;
            const currentRefLineWidth = displayOptions ? displayOptions.refLineWidth : 3;
            const currentRefLineOpacity = displayOptions ? displayOptions.refLineOpacity : 0.9;
            const currentRefLineStyle = displayOptions ? displayOptions.refLineStyle : 'dashed';
            const currentRefLineColor = displayOptions ? displayOptions.refLineColor : '#ffffff';

            const updateOpt = (patch: Partial<DisplayOptions>) => {
              if (onUpdateDisplayOptions) {
                onUpdateDisplayOptions(patch);
              }
            };

            return (
              <div className="space-y-4">
                {/* General Display Options Card */}
                <div className="bg-neutral-800/50 border border-neutral-700/50 p-4 rounded-xl space-y-4">
                  {/* Laps by Color */}
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Palette className="w-5 h-5 text-emerald-400" />
                        Laps by Color
                      </h3>
                      <p className="text-xs text-neutral-400 mt-1 max-w-md">
                        Colorize each individual lap on the track map with a distinct color, matching the velocity chart speed curves for immediate visual comparison.
                      </p>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={lapsColorEnabled}
                        onChange={(e) => {
                          const val = e.target.checked;
                          updateOpt({ lapsByColor: val });
                          onToggleLapsByColor?.(val);
                        }}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-neutral-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                    </label>
                  </div>

                  {/* Remove Pit Time Setting */}
                  <div className="flex items-center justify-between gap-4 pt-3 border-t border-neutral-700/60">
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Timer className="w-5 h-5 text-amber-400" />
                        Remove Pit (Non-Riding) Time
                      </h3>
                      <p className="text-xs text-neutral-400 mt-1 max-w-md">
                        Detect and compress prolonged stationary stops or gaps in the pit lane so active riding stints appear seamlessly on the velocity chart.
                      </p>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={pitTimeEnabled}
                        onChange={(e) => {
                          const val = e.target.checked;
                          updateOpt({ removePitTime: val });
                          onToggleRemovePitTime?.(val);
                        }}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-neutral-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                    </label>
                  </div>

                  {/* Auto-Align Cross-Session GPS Drift */}
                  <div className="flex items-center justify-between gap-4 pt-3 border-t border-neutral-700/60">
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Crosshair className="w-5 h-5 text-cyan-400" />
                        Auto-Align Session GPS Drift
                      </h3>
                      <p className="text-xs text-neutral-400 mt-1 max-w-md">
                        Automatically removes day-to-day rigid GPS ephemeris shift (up to 8m) between your active session and reference line while preserving exact corner-by-corner racing line differences.
                      </p>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={displayOptions ? displayOptions.autoAlignSessionDrift : true}
                        onChange={(e) => updateOpt({ autoAlignSessionDrift: e.target.checked })}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-neutral-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-cyan-500"></div>
                    </label>
                  </div>

                  {/* Minimum Moving Speed */}
                  {pitTimeEnabled && (
                    <div className="flex items-center justify-between gap-4 pt-3 border-t border-neutral-700/60">
                      <div>
                        <h4 className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
                          Minimum Moving Speed
                        </h4>
                        <p className="text-xs text-neutral-400 mt-0.5">
                          Speeds below this threshold during prolonged stops are classified as pit/idle time.
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input 
                          type="number"
                          min={1}
                          max={50}
                          value={minSpeed}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value));
                            updateOpt({ minMovingSpeedKmH: val });
                            onChangeMinMovingSpeed?.(val);
                          }}
                          className="w-16 bg-neutral-900 border border-neutral-700 rounded px-2 py-1 text-right text-sm font-mono text-white focus:outline-none focus:border-emerald-500"
                        />
                        <span className="text-xs text-neutral-400 font-medium">km/h</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Trajectory Line Width Card */}
                <div className="bg-neutral-800/50 border border-neutral-700/50 p-4 rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Sliders className="w-5 h-5 text-sky-400" />
                        Trajectory Line Width
                      </h3>
                      <p className="text-xs text-neutral-400 mt-0.5">
                        Thickness of rider lines and lap paths on the track map.
                      </p>
                    </div>
                    <span className="font-mono text-sm font-bold text-sky-400 bg-neutral-900 border border-neutral-700 px-2.5 py-1 rounded">
                      {currentLineWidth} px
                    </span>
                  </div>
                  <div className="pt-2">
                    <input 
                      type="range"
                      min={1}
                      max={10}
                      step={1}
                      value={currentLineWidth}
                      onChange={(e) => updateOpt({ lineWidth: Number(e.target.value) })}
                      className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-sky-500"
                    />
                    <div className="flex justify-between text-[10px] text-neutral-500 mt-1 font-mono">
                      <span>1 px</span>
                      <span>5 px</span>
                      <span>10 px</span>
                    </div>
                  </div>
                </div>

                {/* Reference Line Styling Card */}
                <div className="bg-neutral-800/50 border border-neutral-700/50 p-4 rounded-xl space-y-4">
                  <div>
                    <h3 className="text-base font-bold text-white flex items-center gap-2">
                      <Eye className="w-5 h-5 text-indigo-400" />
                      Reference Line Styling
                    </h3>
                    <p className="text-xs text-neutral-400 mt-0.5">
                      Visual appearance of the ideal reference racing line on the track map.
                    </p>
                  </div>

                  {/* Reference Line Color */}
                  <div className="pt-3 border-t border-neutral-700/60 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
                        Line Color
                      </span>
                      <span className="text-[11px] text-neutral-400">
                        Default white (#ffffff) ensures strong contrast against colorful lap lines
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <input 
                        type="color"
                        value={currentRefLineColor}
                        onChange={(e) => updateOpt({ refLineColor: e.target.value })}
                        className="w-9 h-9 rounded cursor-pointer border border-neutral-600 bg-neutral-900 p-0.5"
                        title="Pick reference line color"
                      />
                      <input 
                        type="text"
                        value={currentRefLineColor}
                        onChange={(e) => updateOpt({ refLineColor: e.target.value })}
                        className="w-28 bg-neutral-900 border border-neutral-700 rounded px-2.5 py-1 text-sm font-mono text-white focus:outline-none focus:border-indigo-500"
                        placeholder="#ffffff"
                      />
                      <div className="flex items-center gap-1.5 ml-auto">
                        <button
                          type="button"
                          onClick={() => updateOpt({ refLineColor: '#ffffff' })}
                          className={`px-2.5 py-1 text-xs rounded border transition-colors ${
                            currentRefLineColor.toLowerCase() === '#ffffff' 
                              ? 'bg-neutral-200 text-neutral-900 font-bold border-white' 
                              : 'bg-neutral-900 text-neutral-300 border-neutral-700 hover:border-neutral-500'
                          }`}
                        >
                          White (Default)
                        </button>
                        <button
                          type="button"
                          onClick={() => updateOpt({ refLineColor: '#38bdf8' })}
                          className={`px-2.5 py-1 text-xs rounded border transition-colors ${
                            currentRefLineColor.toLowerCase() === '#38bdf8' 
                              ? 'bg-sky-500 text-neutral-950 font-bold border-sky-400' 
                              : 'bg-neutral-900 text-neutral-300 border-neutral-700 hover:border-neutral-500'
                          }`}
                        >
                          Cyan
                        </button>
                        <button
                          type="button"
                          onClick={() => updateOpt({ refLineColor: '#fbbf24' })}
                          className={`px-2.5 py-1 text-xs rounded border transition-colors ${
                            currentRefLineColor.toLowerCase() === '#fbbf24' 
                              ? 'bg-amber-400 text-neutral-950 font-bold border-amber-300' 
                              : 'bg-neutral-900 text-neutral-300 border-neutral-700 hover:border-neutral-500'
                          }`}
                        >
                          Amber
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Reference Line Style (Solid vs Dashed) */}
                  <div className="pt-3 border-t border-neutral-700/60 flex items-center justify-between gap-4">
                    <div>
                      <h4 className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
                        Line Style
                      </h4>
                      <p className="text-xs text-neutral-400 mt-0.5">
                        Choose between dashed or solid stroke for the reference line.
                      </p>
                    </div>
                    <div className="inline-flex rounded-lg bg-neutral-900 p-1 border border-neutral-700 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateOpt({ refLineStyle: 'dashed' })}
                        className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                          currentRefLineStyle === 'dashed'
                            ? 'bg-indigo-600 text-white font-bold shadow'
                            : 'text-neutral-400 hover:text-white'
                        }`}
                      >
                        - - - Dashed
                      </button>
                      <button
                        type="button"
                        onClick={() => updateOpt({ refLineStyle: 'solid' })}
                        className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                          currentRefLineStyle === 'solid'
                            ? 'bg-indigo-600 text-white font-bold shadow'
                            : 'text-neutral-400 hover:text-white'
                        }`}
                      >
                        ─── Solid
                      </button>
                    </div>
                  </div>

                  {/* Reference Line Width */}
                  <div className="pt-3 border-t border-neutral-700/60 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
                        Line Width
                      </span>
                      <span className="font-mono text-xs font-bold text-indigo-400 bg-neutral-900 border border-neutral-700 px-2 py-0.5 rounded">
                        {currentRefLineWidth} px
                      </span>
                    </div>
                    <input 
                      type="range"
                      min={1}
                      max={10}
                      step={1}
                      value={currentRefLineWidth}
                      onChange={(e) => updateOpt({ refLineWidth: Number(e.target.value) })}
                      className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                    <div className="flex justify-between text-[10px] text-neutral-500 font-mono">
                      <span>1 px</span>
                      <span>5 px</span>
                      <span>10 px</span>
                    </div>
                  </div>

                  {/* Reference Line Transparency / Opacity */}
                  <div className="pt-3 border-t border-neutral-700/60 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-neutral-300 uppercase tracking-wider">
                        Line Transparency / Opacity
                      </span>
                      <span className="font-mono text-xs font-bold text-indigo-400 bg-neutral-900 border border-neutral-700 px-2 py-0.5 rounded">
                        {Math.round(currentRefLineOpacity * 100)}%
                      </span>
                    </div>
                    <input 
                      type="range"
                      min={0.1}
                      max={1.0}
                      step={0.05}
                      value={currentRefLineOpacity}
                      onChange={(e) => updateOpt({ refLineOpacity: Number(e.target.value) })}
                      className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                    <div className="flex justify-between text-[10px] text-neutral-500 font-mono">
                      <span>10% (Faint)</span>
                      <span>50%</span>
                      <span>100% (Opaque)</span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Add / Edit Rider or Bike Modal */}
      {editingEntity && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-neutral-800 bg-neutral-950">
              <h2 className="text-lg font-bold text-white">
                {editingEntity.mode === 'add' ? 'Add' : 'Edit'} {editingEntity.type === 'rider' ? 'Rider' : 'Bike'}
              </h2>
              <button
                onClick={() => setEditingEntity(null)}
                className="text-neutral-400 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">
                  {editingEntity.type === 'rider' ? 'Rider Name' : 'Bike Name'}
                </label>
                <input
                  type="text"
                  autoFocus
                  value={editingEntity.name}
                  onChange={(e) => setEditingEntity({ ...editingEntity, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveEditingEntity();
                    if (e.key === 'Escape') setEditingEntity(null);
                  }}
                  placeholder={editingEntity.type === 'rider' ? 'e.g., Art' : 'e.g., Yamaha R9'}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                />
                {editingEntity.mode === 'edit' && (
                  <p className="text-[11px] text-neutral-500 mt-1">
                    ID: <span className="font-mono">{editingEntity.id}</span> — name changes propagate automatically to all linked sessions{editingEntity.type === 'bike' ? ' and track reference lines' : ''}.
                  </p>
                )}
              </div>

              <label className="flex items-center justify-between p-3 bg-neutral-800/60 border border-neutral-700/70 rounded-lg cursor-pointer hover:border-neutral-600 transition-colors select-none">
                <div>
                  <span className="text-sm font-medium text-white block">
                    Set as Default {editingEntity.type === 'rider' ? 'Rider' : 'Bike'}
                  </span>
                  <span className="text-xs text-neutral-400">
                    Automatically assigned to newly uploaded track sessions
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={editingEntity.isDefault}
                  onChange={(e) => setEditingEntity({ ...editingEntity, isDefault: e.target.checked })}
                  className="w-4 h-4 rounded bg-neutral-900 border-neutral-600 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                />
              </label>
            </div>

            <div className="p-4 border-t border-neutral-800 bg-neutral-950 flex justify-end gap-2">
              <button
                onClick={() => setEditingEntity(null)}
                className="px-4 py-2 text-sm font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEditingEntity}
                className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors flex items-center gap-2"
              >
                <Save className="w-4 h-4" />
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
