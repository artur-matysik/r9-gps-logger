import { useState, useEffect } from 'react';
import { Edit2, Trash2, MapPin, Check, Plus } from 'lucide-react';
import { getSavedTracks, fetchRemoteTracks, deleteTrack, editTrack } from '../utils/trackManager';
import type { SavedTrack } from '../utils/trackManager';

interface ConfigPanelProps {
  onSelectTrack?: (track: SavedTrack) => void;
  onEditTrack?: (track: SavedTrack) => void;
}

export default function ConfigPanel({ onSelectTrack, onEditTrack }: ConfigPanelProps) {
  const [activeTab, setActiveTab] = useState<'tracks' | 'riders' | 'bikes'>('tracks');
  
  // Tracks state
  const [tracks, setTracks] = useState<SavedTrack[]>(getSavedTracks());

  useEffect(() => {
    fetchRemoteTracks().then(setTracks);
  }, []);

  // Config state
  const [riders, setRiders] = useState<{id: string, name: string, isDefault: boolean}[]>([]);
  const [bikes, setBikes] = useState<{id: string, name: string, isDefault: boolean}[]>([]);

  useEffect(() => {
    fetch('/api/config')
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
    try {
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riders: newRiders, bikes: newBikes })
      });
      if (!res.ok) throw new Error('API not ready');
    } catch (e) {
      // Fallback to local storage
      localStorage.setItem('r9_config', JSON.stringify({ riders: newRiders, bikes: newBikes }));
    }
  };

  const handleAddRider = () => {
    const name = prompt("Enter new Rider name:");
    if (name) {
      const newRider = { id: Date.now().toString(), name, isDefault: riders.length === 0 };
      saveConfig([...riders, newRider], bikes);
    }
  };

  const handleAddBike = () => {
    const name = prompt("Enter new Bike name:");
    if (name) {
      const newBike = { id: Date.now().toString(), name, isDefault: bikes.length === 0 };
      saveConfig(riders, [...bikes, newBike]);
    }
  };

  const setDefaultRider = (id: string) => {
    saveConfig(riders.map(r => ({ ...r, isDefault: r.id === id })), bikes);
  };

  const setDefaultBike = (id: string) => {
    saveConfig(riders, bikes.map(b => ({ ...b, isDefault: b.id === id })));
  };

  const deleteRider = (id: string) => {
    saveConfig(riders.filter(r => r.id !== id), bikes);
  };

  const deleteBike = (id: string) => {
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
        </div>
        
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {activeTab === 'tracks' && (
            <>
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
                        <span>{(track.sectors || []).length} Sectors</span>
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
                    <span className="font-medium text-white">{rider.name}</span>
                  </div>
                  <button onClick={() => deleteRider(rider.id)} className="p-2 text-neutral-400 hover:text-red-500 transition-colors rounded hover:bg-neutral-700">
                    <Trash2 className="w-4 h-4" />
                  </button>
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
                    <span className="font-medium text-white">{bike.name}</span>
                  </div>
                  <button onClick={() => deleteBike(bike.id)} className="p-2 text-neutral-400 hover:text-red-500 transition-colors rounded hover:bg-neutral-700">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
