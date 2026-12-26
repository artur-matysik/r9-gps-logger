import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { parseTelemetryFile, TrackPoint } from './parser';
import { generateVboContent } from './vboWriter';

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, '../../data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
const RAW_DIR = path.join(SESSIONS_DIR, 'raw');
const VBO_DIR = path.join(SESSIONS_DIR, 'vbo');
const PARSED_DIR = path.join(SESSIONS_DIR, 'parsed');

// Ensure directories exist
[DATA_DIR, SESSIONS_DIR, RAW_DIR, VBO_DIR, PARSED_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

app.use(cors());
app.use(compression());
app.use(express.json({ limit: '50mb' }));

// Helper to read/write JSON
const readJson = (file: string, defaultData: any = {}) => {
  const p = path.join(DATA_DIR, file);
  if (!fs.existsSync(p)) {
    fs.writeFileSync(p, JSON.stringify(defaultData, null, 2));
    return defaultData;
  }
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (err) {
    console.error(`Error parsing ${file}:`, err);
    return defaultData;
  }
};

const writeJson = (file: string, data: any) => {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
};

// Path helpers
const getRawFilePath = (id: string): string => {
  const inRaw = path.join(RAW_DIR, id);
  if (fs.existsSync(inRaw)) return inRaw;
  const inRoot = path.join(SESSIONS_DIR, id);
  if (fs.existsSync(inRoot)) return inRoot;
  return inRaw;
};

const getVboFilePath = (id: string): string => {
  const baseName = path.parse(id).name;
  return path.join(VBO_DIR, `${baseName}.vbo`);
};

const getParsedFilePath = (id: string): string => {
  const baseName = path.parse(id).name;
  return path.join(PARSED_DIR, `${baseName}.json`);
};

// Distance calculation helper
const calculateDistance = (points: TrackPoint[]): number => {
  let total = 0;
  const R = 6371e3; // meters
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1], p2 = points[i];
    const phi1 = p1.lat * Math.PI / 180, phi2 = p2.lat * Math.PI / 180;
    const dPhi = (p2.lat - p1.lat) * Math.PI / 180;
    const dLambda = (p2.lng - p1.lng) * Math.PI / 180;
    const a = Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
              Math.cos(phi1) * Math.cos(phi2) *
              Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    total += R * c;
  }
  return Math.round(total);
};

// Ensure session has pre-parsed JSON and standardized VBO artifacts generated
async function ensureSessionArtifacts(sessionId: string, sessionMeta?: any): Promise<TrackPoint[]> {
  const parsedPath = getParsedFilePath(sessionId);
  if (fs.existsSync(parsedPath)) {
    try {
      const content = fs.readFileSync(parsedPath, 'utf-8');
      return JSON.parse(content);
    } catch (e) {
      console.warn(`Failed reading cached parsed JSON for ${sessionId}, re-parsing...`);
    }
  }

  const rawPath = getRawFilePath(sessionId);
  if (!fs.existsSync(rawPath)) {
    throw new Error(`Raw telemetry file not found for session ${sessionId}`);
  }

  const points = await parseTelemetryFile(rawPath, sessionMeta?.original_filename || sessionId);
  if (points.length > 0) {
    fs.writeFileSync(parsedPath, JSON.stringify(points));

    const vboPath = getVboFilePath(sessionId);
    if (!fs.existsSync(vboPath)) {
      const vboContent = generateVboContent(points, {
        rider_name: sessionMeta?.rider_name,
        bike_name: sessionMeta?.bike_name,
        track_name: sessionMeta?.track_name,
        original_filename: sessionMeta?.original_filename || sessionId,
      });
      fs.writeFileSync(vboPath, vboContent, 'utf-8');
    }
  }
  return points;
}

interface ProfileItem {
  id: string;
  name: string;
  isDefault: boolean;
}

interface UserConfig {
  riders: ProfileItem[];
  bikes: ProfileItem[];
}

// Reconciles sessions and track reference lines with config profiles (assigns missing IDs and propagates display names)
function reconcileEntityIdsAndNames(
  config: UserConfig,
  sessions: any[],
  tracks: any[],
  previousConfig?: UserConfig
): { sessionsChanged: boolean; tracksChanged: boolean } {
  const ridersById = new Map<string, ProfileItem>();
  const ridersByNameLower = new Map<string, ProfileItem>();
  (config.riders || []).forEach(r => {
    if (r && r.id && r.name) {
      ridersById.set(r.id, r);
      ridersByNameLower.set(r.name.trim().toLowerCase(), r);
    }
  });

  const bikesById = new Map<string, ProfileItem>();
  const bikesByNameLower = new Map<string, ProfileItem>();
  (config.bikes || []).forEach(b => {
    if (b && b.id && b.name) {
      bikesById.set(b.id, b);
      bikesByNameLower.set(b.name.trim().toLowerCase(), b);
    }
  });

  // Also map old names -> profile via previousConfig if a rename happened
  const oldRiderNameToProfile = new Map<string, ProfileItem>();
  const oldBikeNameToProfile = new Map<string, ProfileItem>();
  if (previousConfig) {
    (previousConfig.riders || []).forEach(oldR => {
      const updated = ridersById.get(oldR.id);
      if (updated && oldR.name) {
        oldRiderNameToProfile.set(oldR.name.trim().toLowerCase(), updated);
      }
    });
    (previousConfig.bikes || []).forEach(oldB => {
      const updated = bikesById.get(oldB.id);
      if (updated && oldB.name) {
        oldBikeNameToProfile.set(oldB.name.trim().toLowerCase(), updated);
      }
    });
  }

  let sessionsChanged = false;
  for (const s of sessions) {
    // Reconcile Rider
    let matchedRider: ProfileItem | undefined;
    if (s.rider_id && ridersById.has(s.rider_id)) {
      matchedRider = ridersById.get(s.rider_id);
    } else if (s.rider_name && typeof s.rider_name === 'string') {
      const key = s.rider_name.trim().toLowerCase();
      matchedRider = oldRiderNameToProfile.get(key) || ridersByNameLower.get(key);
    }

    if (matchedRider) {
      if (s.rider_id !== matchedRider.id || s.rider_name !== matchedRider.name) {
        const nameChanged = s.rider_name !== matchedRider.name;
        s.rider_id = matchedRider.id;
        s.rider_name = matchedRider.name;
        sessionsChanged = true;
        if (nameChanged) {
          const vboPath = getVboFilePath(s.id);
          if (fs.existsSync(vboPath)) {
            try { fs.unlinkSync(vboPath); } catch {}
          }
        }
      }
    }

    // Reconcile Bike
    let matchedBike: ProfileItem | undefined;
    if (s.bike_id && bikesById.has(s.bike_id)) {
      matchedBike = bikesById.get(s.bike_id);
    } else if (s.bike_name && typeof s.bike_name === 'string') {
      const key = s.bike_name.trim().toLowerCase();
      matchedBike = oldBikeNameToProfile.get(key) || bikesByNameLower.get(key);
    }

    if (matchedBike) {
      if (s.bike_id !== matchedBike.id || s.bike_name !== matchedBike.name) {
        const nameChanged = s.bike_name !== matchedBike.name;
        s.bike_id = matchedBike.id;
        s.bike_name = matchedBike.name;
        sessionsChanged = true;
        if (nameChanged) {
          const vboPath = getVboFilePath(s.id);
          if (fs.existsSync(vboPath)) {
            try { fs.unlinkSync(vboPath); } catch {}
          }
        }
      }
    }
  }

  let tracksChanged = false;
  const reconcileRefLine = (ref: any) => {
    if (!ref || typeof ref !== 'object') return;
    let matchedBike: ProfileItem | undefined;
    let oldBikeName: string | null = ref.bikeName || null;

    if (ref.bikeId && bikesById.has(ref.bikeId)) {
      matchedBike = bikesById.get(ref.bikeId);
    } else if (ref.bikeName && typeof ref.bikeName === 'string') {
      const key = ref.bikeName.trim().toLowerCase();
      matchedBike = oldBikeNameToProfile.get(key) || bikesByNameLower.get(key);
    }

    if (matchedBike) {
      if (ref.bikeId !== matchedBike.id || ref.bikeName !== matchedBike.name) {
        if (oldBikeName && typeof ref.name === 'string' && ref.name.startsWith(oldBikeName + ' ')) {
          ref.name = matchedBike.name + ref.name.substring(oldBikeName.length);
        }
        ref.bikeId = matchedBike.id;
        ref.bikeName = matchedBike.name;
        tracksChanged = true;
      }
    }
  };

  for (const track of tracks) {
    if (track.referenceLine) {
      reconcileRefLine(track.referenceLine);
    }
    if (Array.isArray(track.referenceLines)) {
      track.referenceLines.forEach(reconcileRefLine);
    }
  }

  return { sessionsChanged, tracksChanged };
}

// Config Endpoints
app.get('/api/config', (req, res) => {
  const config = readJson('config.json', { riders: [], bikes: [] });
  res.json(config);
});

app.put('/api/config', (req, res) => {
  const previousConfig = readJson('config.json', { riders: [], bikes: [] });
  const newConfig: UserConfig = {
    riders: Array.isArray(req.body?.riders) ? req.body.riders : [],
    bikes: Array.isArray(req.body?.bikes) ? req.body.bikes : [],
  };
  writeJson('config.json', newConfig);

  const sessions = readJson('sessions.json', []);
  const tracks = readJson('tracks.json', []);
  const { sessionsChanged, tracksChanged } = reconcileEntityIdsAndNames(newConfig, sessions, tracks, previousConfig);

  if (sessionsChanged) writeJson('sessions.json', sessions);
  if (tracksChanged) writeJson('tracks.json', tracks);

  res.json({ success: true, config: newConfig, sessionsUpdated: sessionsChanged, tracksUpdated: tracksChanged });
});

// Tracks Endpoints
app.get('/api/tracks', (req, res) => {
  const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
  const sessions = readJson('sessions.json', []);
  const tracks = readJson('tracks.json', []);
  const { sessionsChanged, tracksChanged } = reconcileEntityIdsAndNames(config, sessions, tracks);
  if (sessionsChanged) writeJson('sessions.json', sessions);
  if (tracksChanged) writeJson('tracks.json', tracks);
  res.json(tracks);
});

app.put('/api/tracks', (req, res) => {
  const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
  const sessions = readJson('sessions.json', []);
  const tracks = Array.isArray(req.body) ? req.body : [];
  reconcileEntityIdsAndNames(config, sessions, tracks);
  writeJson('tracks.json', tracks);
  res.json({ success: true });
});

// Sessions Endpoints
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, RAW_DIR),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});

const upload = multer({ 
  storage,
  fileFilter: (req, file, cb) => {
    const allowedExts = ['.txt', '.csv', '.vbo', '.log'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExts.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only .txt, .csv, .vbo, and .log are allowed.'));
    }
  }
});

app.post('/api/sessions/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  try {
    const points = await parseTelemetryFile(req.file.path, req.file.originalname);
    if (points.length === 0) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'No valid GPS points found in file' });
    }

    const start_time = points[0].time;
    const end_time = points[points.length - 1].time;

    const sessions = readJson('sessions.json', []);
    
    // Check for duplicates
    if (req.body.force !== 'true') {
      const startMs = new Date(start_time).getTime();
      const endMs = new Date(end_time).getTime();

      const duplicate = sessions.find((s: any) => {
        const sStartMs = new Date(s.start_time).getTime();
        const sEndMs = new Date(s.end_time).getTime();
        return Math.abs(sStartMs - startMs) <= 10000 && Math.abs(sEndMs - endMs) <= 10000;
      });
      
      if (duplicate) {
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        return res.status(409).json({ 
          error: 'Duplicate session', 
          existingSession: duplicate 
        });
      }
    }

    const total_distance = calculateDistance(points);

    const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
    let resolvedRiderId: string | null = req.body.rider_id || null;
    let resolvedRiderName: string | null = req.body.rider_name || null;
    if (resolvedRiderId) {
      const r = (config.riders || []).find(item => item.id === resolvedRiderId);
      if (r) resolvedRiderName = r.name;
    } else if (resolvedRiderName) {
      const r = (config.riders || []).find(item => item.name.trim().toLowerCase() === resolvedRiderName!.trim().toLowerCase());
      if (r) {
        resolvedRiderId = r.id;
        resolvedRiderName = r.name;
      }
    }

    let resolvedBikeId: string | null = req.body.bike_id || null;
    let resolvedBikeName: string | null = req.body.bike_name || null;
    if (resolvedBikeId) {
      const b = (config.bikes || []).find(item => item.id === resolvedBikeId);
      if (b) resolvedBikeName = b.name;
    } else if (resolvedBikeName) {
      const b = (config.bikes || []).find(item => item.name.trim().toLowerCase() === resolvedBikeName!.trim().toLowerCase());
      if (b) {
        resolvedBikeId = b.id;
        resolvedBikeName = b.name;
      }
    }

    // Save standardized VBO and lean JSON artifacts
    const vboPath = getVboFilePath(req.file.filename);
    const parsedPath = getParsedFilePath(req.file.filename);

    const vboContent = generateVboContent(points, {
      rider_name: resolvedRiderName,
      bike_name: resolvedBikeName,
      track_name: req.body.track_name || null,
      original_filename: req.file.originalname,
    });
    fs.writeFileSync(vboPath, vboContent, 'utf-8');
    fs.writeFileSync(parsedPath, JSON.stringify(points));

    const newSession = {
      id: req.file.filename,
      original_filename: req.file.originalname,
      start_time: start_time,
      end_time: end_time,
      total_distance,
      track_name: req.body.track_name || null,
      rider_id: resolvedRiderId,
      rider_name: resolvedRiderName,
      bike_id: resolvedBikeId,
      bike_name: resolvedBikeName,
      best_lap_time: null,
      lap_count: 0,
      notes: req.body.notes || "",
      created_at: new Date().toISOString(),
    };

    sessions.push(newSession);
    writeJson('sessions.json', sessions);

    res.json(newSession);
  } catch (err: any) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: 'Failed to process telemetry file: ' + err.message });
  }
});

// RAW UPLOAD ROUTE (Bypasses Multer for ESP32 and Android Relay)
app.post('/api/sessions/upload-raw', async (req, res) => {
  const filename = req.query.filename as string;
  if (!filename) return res.status(400).json({ error: 'Missing filename' });

  const safeFilename = Date.now() + '-' + path.basename(filename);
  const destPath = path.join(RAW_DIR, safeFilename);

  const writeStream = fs.createWriteStream(destPath);
  req.pipe(writeStream);

  writeStream.on('finish', async () => {
    try {
      const points = await parseTelemetryFile(destPath, filename);
      if (points.length === 0) {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        return res.status(400).json({ error: 'No valid GPS points found in file' });
      }

      const sessions = readJson('sessions.json', []);
      const start_time = points[0].time;
      const end_time = points[points.length - 1].time;
      const total_distance = calculateDistance(points);

      const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
      const defaultRider = (config.riders || []).find(r => r.isDefault);
      const defaultBike = (config.bikes || []).find(b => b.isDefault);

      // Generate standardized VBO and parsed JSON
      const vboPath = getVboFilePath(safeFilename);
      const parsedPath = getParsedFilePath(safeFilename);

      const vboContent = generateVboContent(points, {
        rider_name: defaultRider?.name || null,
        bike_name: defaultBike?.name || null,
        original_filename: filename,
      });
      fs.writeFileSync(vboPath, vboContent, 'utf-8');
      fs.writeFileSync(parsedPath, JSON.stringify(points));

      const newSession = {
        id: safeFilename,
        original_filename: filename,
        start_time: start_time,
        end_time: end_time,
        total_distance,
        track_name: null,
        rider_id: defaultRider?.id || null,
        rider_name: defaultRider?.name || null,
        bike_id: defaultBike?.id || null,
        bike_name: defaultBike?.name || null,
        best_lap_time: null,
        lap_count: 0,
        notes: "",
        created_at: new Date().toISOString(),
      };

      sessions.push(newSession);
      writeJson('sessions.json', sessions);
      res.json(newSession);
    } catch (err: any) {
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      res.status(500).json({ error: err.message });
    }
  });

  writeStream.on('error', (err) => {
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    res.status(500).json({ error: err.message });
  });
});

app.get('/api/sessions', (req, res) => {
  const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
  let sessions = readJson('sessions.json', []);
  const tracks = readJson('tracks.json', []);
  const { sessionsChanged, tracksChanged } = reconcileEntityIdsAndNames(config, sessions, tracks);
  if (sessionsChanged) writeJson('sessions.json', sessions);
  if (tracksChanged) writeJson('tracks.json', tracks);

  const { rider_id, rider_name, bike_id, bike_name, track_name, date } = req.query;

  if (rider_id && typeof rider_id === 'string') {
    sessions = sessions.filter((s: any) => s.rider_id === rider_id);
  } else if (rider_name && typeof rider_name === 'string') {
    sessions = sessions.filter((s: any) => s.rider_name === rider_name);
  }
  if (bike_id && typeof bike_id === 'string') {
    sessions = sessions.filter((s: any) => s.bike_id === bike_id);
  } else if (bike_name && typeof bike_name === 'string') {
    sessions = sessions.filter((s: any) => s.bike_name === bike_name);
  }
  if (track_name && typeof track_name === 'string') {
    sessions = sessions.filter((s: any) => s.track_name === track_name);
  }
  if (date && typeof date === 'string') {
    sessions = sessions.filter((s: any) => {
      if (!s.start_time) return false;
      const d = new Date(s.start_time);
      const pad = (n: number) => n.toString().padStart(2, '0');
      const dStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      return dStr === date;
    });
  }

  res.json(sessions);
});

app.get('/api/sessions/:id', (req, res) => {
  const sessions = readJson('sessions.json', []);
  const session = sessions.find((s: any) => s.id === req.params.id);
  if (session) {
    res.json(session);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

app.put('/api/sessions/:id', (req, res) => {
  const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
  const sessions = readJson('sessions.json', []);
  const index = sessions.findIndex((s: any) => s.id === req.params.id);
  if (index !== -1) {
    const prev = sessions[index];
    const updates = { ...req.body };

    // Resolve rider_id / rider_name consistency
    if ('rider_id' in updates || 'rider_name' in updates) {
      if (updates.rider_id === null || (updates.rider_name === null && !updates.rider_id)) {
        updates.rider_id = null;
        updates.rider_name = null;
      } else if (updates.rider_id) {
        const r = (config.riders || []).find(item => item.id === updates.rider_id);
        if (r) updates.rider_name = r.name;
      } else if (updates.rider_name) {
        const r = (config.riders || []).find(item => item.name.trim().toLowerCase() === String(updates.rider_name).trim().toLowerCase());
        if (r) {
          updates.rider_id = r.id;
          updates.rider_name = r.name;
        } else {
          updates.rider_id = null;
        }
      }
    }

    // Resolve bike_id / bike_name consistency
    if ('bike_id' in updates || 'bike_name' in updates) {
      if (updates.bike_id === null || (updates.bike_name === null && !updates.bike_id)) {
        updates.bike_id = null;
        updates.bike_name = null;
      } else if (updates.bike_id) {
        const b = (config.bikes || []).find(item => item.id === updates.bike_id);
        if (b) updates.bike_name = b.name;
      } else if (updates.bike_name) {
        const b = (config.bikes || []).find(item => item.name.trim().toLowerCase() === String(updates.bike_name).trim().toLowerCase());
        if (b) {
          updates.bike_id = b.id;
          updates.bike_name = b.name;
        } else {
          updates.bike_id = null;
        }
      }
    }

    const metaChanged =
      ('rider_name' in updates && updates.rider_name !== prev.rider_name) ||
      ('bike_name' in updates && updates.bike_name !== prev.bike_name) ||
      ('track_name' in updates && updates.track_name !== prev.track_name);

    sessions[index] = { ...prev, ...updates };
    writeJson('sessions.json', sessions);

    if (metaChanged) {
      const vboPath = getVboFilePath(req.params.id);
      if (fs.existsSync(vboPath)) {
        try { fs.unlinkSync(vboPath); } catch {}
      }
    }

    res.json(sessions[index]);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

app.delete('/api/sessions/:id', (req, res) => {
  const sessions = readJson('sessions.json', []);
  const filtered = sessions.filter((s: any) => s.id !== req.params.id);
  writeJson('sessions.json', filtered);

  // Clean up all artifact files (raw, vbo, parsed)
  const rawPath = getRawFilePath(req.params.id);
  const vboPath = getVboFilePath(req.params.id);
  const parsedPath = getParsedFilePath(req.params.id);

  if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
  if (fs.existsSync(vboPath)) fs.unlinkSync(vboPath);
  if (fs.existsSync(parsedPath)) fs.unlinkSync(parsedPath);

  res.json({ success: true });
});

// Telemetry Data Endpoint: Returns lean, pre-parsed JSON array for fast web-app rendering
app.get('/api/sessions/:id/data', async (req, res) => {
  const sessions = readJson('sessions.json', []);
  const sessionMeta = sessions.find((s: any) => s.id === req.params.id);

  try {
    const points = await ensureSessionArtifacts(req.params.id, sessionMeta);
    res.json(points);
  } catch (err: any) {
    res.status(404).json({ error: err.message || 'Session data not found' });
  }
});

// Export Endpoint: Allows downloading standardized VBO or original raw file
app.get('/api/sessions/:id/export', async (req, res) => {
  const format = (req.query.format as string || 'vbo').toLowerCase();
  const sessions = readJson('sessions.json', []);
  const sessionMeta = sessions.find((s: any) => s.id === req.params.id);

  if (format === 'raw') {
    const rawPath = getRawFilePath(req.params.id);
    if (fs.existsSync(rawPath)) {
      return res.download(rawPath, sessionMeta?.original_filename || req.params.id);
    }
    return res.status(404).json({ error: 'Raw file not found' });
  }

  // Default: VBO
  try {
    await ensureSessionArtifacts(req.params.id, sessionMeta);
    const vboPath = getVboFilePath(req.params.id);
    if (fs.existsSync(vboPath)) {
      const baseName = path.parse(sessionMeta?.original_filename || req.params.id).name;
      return res.download(vboPath, `${baseName}.vbo`);
    }
    return res.status(404).json({ error: 'VBO file not found' });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to prepare VBO export: ' + err.message });
  }
});

// Graceful Migration: Move legacy files into raw/, reconcile rider/bike IDs, and generate VBO & JSON
function runStartupMigration() {
  try {
    const files = fs.readdirSync(SESSIONS_DIR);
    const config: UserConfig = readJson('config.json', { riders: [], bikes: [] });
    const sessions = readJson('sessions.json', []);
    const tracks = readJson('tracks.json', []);

    const { sessionsChanged, tracksChanged } = reconcileEntityIdsAndNames(config, sessions, tracks);
    if (sessionsChanged) writeJson('sessions.json', sessions);
    if (tracksChanged) writeJson('tracks.json', tracks);

    for (const file of files) {
      const fullPath = path.join(SESSIONS_DIR, file);
      if (fs.statSync(fullPath).isDirectory()) continue;

      // Move into raw/
      const targetRawPath = path.join(RAW_DIR, file);
      if (!fs.existsSync(targetRawPath)) {
        fs.renameSync(fullPath, targetRawPath);
        console.log(`Migrated legacy file to raw/: ${file}`);
      } else {
        fs.unlinkSync(fullPath);
      }
    }

    // Ensure all sessions have VBO and JSON generated
    for (const session of sessions) {
      ensureSessionArtifacts(session.id, session).catch(err => {
        console.error(`Migration error for session ${session.id}:`, err);
      });
    }
  } catch (err) {
    console.error('Error during startup migration:', err);
  }
}

runStartupMigration();

app.listen(PORT, () => {
  console.log(`Backend API listening on port ${PORT}`);
});
