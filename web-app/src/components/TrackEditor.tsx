interface TrackEditorProps {
  bearing: number;
  width: number;
  mapOffset?: { lat: number; lng: number };
  isUpdating?: boolean;
  onChange: (bearing: number, width: number, offsetLat: number, offsetLng: number) => void;
  onSave: () => void;
  onCancel: () => void;
}

export default function TrackEditor({ bearing, width, mapOffset, isUpdating, onChange, onSave, onCancel }: TrackEditorProps) {
  const currentLat = mapOffset?.lat || 0;
  const currentLng = mapOffset?.lng || 0;
  
  // ~1 meter in degrees (very rough approximation for equator, but good enough for small nudges)
  const NUDGE_STEP = 0.000009;

  return (
    <div className="absolute top-4 right-4 w-72 bg-neutral-900 border border-neutral-700 rounded-lg shadow-xl p-4 text-white z-10 backdrop-blur-md bg-opacity-95">
      <h3 className="text-sm font-bold text-neutral-200 mb-4 uppercase tracking-wide">Track Editor</h3>
      
      <div className="space-y-5">
        <div>
          <label className="text-xs text-neutral-400 mb-2 flex justify-between">
            Gate Direction (Bearing)
            <span className="text-emerald-400 font-mono">{bearing}°</span>
          </label>
          <input 
            type="range" min="0" max="359" value={bearing}
            onChange={(e) => onChange(parseInt(e.target.value), width, currentLat, currentLng)}
            className="w-full h-1 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
          />
        </div>

        <div>
          <label className="text-xs text-neutral-400 mb-2 flex justify-between">
            Gate Width
            <span className="text-emerald-400 font-mono">{width}m</span>
          </label>
          <input 
            type="range" min="10" max="100" value={width}
            onChange={(e) => onChange(bearing, parseInt(e.target.value), currentLat, currentLng)}
            className="w-full h-1 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
          />
        </div>

        <div className="border-t border-neutral-700 pt-4">
          <label className="text-xs text-neutral-400 mb-2 block text-center">
            Map Calibration (Nudge)
          </label>
          <div className="flex flex-col items-center gap-1">
            <button 
              onClick={() => onChange(bearing, width, currentLat + NUDGE_STEP, currentLng)}
              className="bg-neutral-800 hover:bg-neutral-700 p-1.5 rounded"
            >↑</button>
            <div className="flex gap-4">
              <button 
                onClick={() => onChange(bearing, width, currentLat, currentLng - NUDGE_STEP)}
                className="bg-neutral-800 hover:bg-neutral-700 p-1.5 px-3 rounded"
              >←</button>
              <button 
                onClick={() => onChange(bearing, width, currentLat, currentLng + NUDGE_STEP)}
                className="bg-neutral-800 hover:bg-neutral-700 p-1.5 px-3 rounded"
              >→</button>
            </div>
            <button 
              onClick={() => onChange(bearing, width, currentLat - NUDGE_STEP, currentLng)}
              className="bg-neutral-800 hover:bg-neutral-700 p-1.5 rounded"
            >↓</button>
          </div>
        </div>

        <div className="flex gap-2 pt-2 mt-2">
          <button 
            onClick={onCancel}
            className="flex-1 bg-neutral-700 hover:bg-neutral-600 text-white text-xs py-2 rounded font-medium transition-colors"
          >
            Cancel
          </button>
          <button 
            onClick={onSave}
            className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs py-2 rounded font-bold transition-colors"
          >
            {isUpdating ? 'Update Track' : 'Save Track'}
          </button>
        </div>
      </div>
    </div>
  );
}
