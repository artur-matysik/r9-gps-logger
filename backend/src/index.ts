import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import chokidar from 'chokidar';

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, '../../data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

app.use(cors());
app.use(express.json());

// Helper to read/write JSON
const readJson = (file: string, defaultData: any = {}) => {
  const p = path.join(DATA_DIR, file);
  if (!fs.existsSync(p)) {
    fs.writeFileSync(p, JSON.stringify(defaultData, null, 2));
    return defaultData;
  }
  return JSON.parse(fs.readFileSync(p, 'utf-8'));
};

const writeJson = (file: string, data: any) => {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
};

// Config Endpoints
app.get('/api/config', (req, res) => {
  const config = readJson('config.json', { riders: [], bikes: [] });
  res.json(config);
});

app.put('/api/config', (req, res) => {
  writeJson('config.json', req.body);
  res.json({ success: true });
});

// Tracks Endpoints
app.get('/api/tracks', (req, res) => {
  res.json(readJson('tracks.json', []));
});

app.put('/api/tracks', (req, res) => {
  writeJson('tracks.json', req.body);
  res.json({ success: true });
});

// Sessions Endpoints
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, SESSIONS_DIR),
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

import { parseTelemetryFile } from './parser';

app.post('/api/sessions/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  try {
    const points = await parseTelemetryFile(req.file.path, req.file.originalname);
    if (points.length === 0) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'No valid GPS points found in file' });
    }

    const start_time = points[0].time;
    const end_time = points[points.length - 1].time;
    const duration = new Date(end_time).getTime() - new Date(start_time).getTime();

    const sessions = readJson('sessions.json', []);
    
    // Check for duplicates
    if (req.body.force !== 'true') {
      const startMs = new Date(start_time).getTime();
      const endMs = new Date(end_time).getTime();

      const duplicate = sessions.find((s: any) => {
        const sStartMs = new Date(s.start_time).getTime();
        const sEndMs = new Date(s.end_time).getTime();
        // Allow up to 10 seconds difference in start/stop times for different formats
        return Math.abs(sStartMs - startMs) <= 10000 && Math.abs(sEndMs - endMs) <= 10000;
      });
      
      if (duplicate) {
        fs.unlinkSync(req.file.path);
        return res.status(409).json({ 
          error: 'Duplicate session', 
          existingSession: duplicate 
        });
      }
    }

    // Calculate total distance
    let total_distance = 0;
    const R = 6371e3; // metres
    for (let i = 1; i < points.length; i++) {
      const p1 = points[i - 1], p2 = points[i];
      const phi1 = p1.lat * Math.PI/180, phi2 = p2.lat * Math.PI/180;
      const dPhi = (p2.lat - p1.lat) * Math.PI/180;
      const dLambda = (p2.lng - p1.lng) * Math.PI/180;
      const a = Math.sin(dPhi/2) * Math.sin(dPhi/2) +
                Math.cos(phi1) * Math.cos(phi2) *
                Math.sin(dLambda/2) * Math.sin(dLambda/2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
      total_distance += R * c;
    }

    const newSession = {
      id: req.file.filename,
      original_filename: req.file.originalname,
      start_time: start_time,
      end_time: end_time,
      total_distance: Math.round(total_distance),
      track_name: req.body.track_name || null,
      rider_name: req.body.rider_name || null,
      bike_name: req.body.bike_name || null,
      best_lap_time: null,
      lap_count: 0,
      notes: req.body.notes || "",
      created_at: new Date().toISOString(),
    };

    sessions.push(newSession);
    writeJson('sessions.json', sessions);

    res.json(newSession);
  } catch (err: any) {
    fs.unlinkSync(req.file.path);
    res.status(500).json({ error: 'Failed to parse telemetry file: ' + err.message });
  }
});

// RAW UPLOAD ROUTE (Bypasses Multer for ESP32 HTTPClient)
app.post('/api/sessions/upload-raw', async (req, res) => {
  const filename = req.query.filename as string;
  if (!filename) return res.status(400).json({ error: 'Missing filename' });

  const safeFilename = Date.now() + '-' + path.basename(filename);
  const destPath = path.join(SESSIONS_DIR, safeFilename);

  const writeStream = fs.createWriteStream(destPath);
  req.pipe(writeStream);

  writeStream.on('finish', async () => {
    try {
      const points = await parseTelemetryFile(destPath, filename);
      if (points.length === 0) {
        fs.unlinkSync(destPath);
        return res.status(400).json({ error: 'No valid GPS points found in file' });
      }

      const sessions = readJson('sessions.json', []);
      const start_time = points[0].time;
      const end_time = points[points.length - 1].time;

      const newSession = {
        id: safeFilename,
        original_filename: filename,
        start_time: start_time,
        end_time: end_time,
        total_distance: 0,
        track_name: null,
        rider_name: null,
        bike_name: null,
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
  res.json(readJson('sessions.json', []));
});

app.put('/api/sessions/:id', (req, res) => {
  const sessions = readJson('sessions.json', []);
  const index = sessions.findIndex((s: any) => s.id === req.params.id);
  if (index !== -1) {
    sessions[index] = { ...sessions[index], ...req.body };
    writeJson('sessions.json', sessions);
    res.json(sessions[index]);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

app.delete('/api/sessions/:id', (req, res) => {
  const sessions = readJson('sessions.json', []);
  const filtered = sessions.filter((s: any) => s.id !== req.params.id);
  writeJson('sessions.json', filtered);
  // Also delete file
  const filePath = path.join(SESSIONS_DIR, req.params.id);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  res.json({ success: true });
});

app.get('/api/sessions/:id/data', (req, res) => {
  // Wait, frontend expects JSON if format=json. 
  // Let's modify frontend to fetch the raw file instead of parsing it here, or serve the file as text.
  // Actually, I can just serve the raw file and the frontend can parse it.
  const filePath = path.join(SESSIONS_DIR, req.params.id);
  if (fs.existsSync(filePath)) {
    res.sendFile(filePath);
  } else {
    res.status(404).json({ error: 'File not found' });
  }
});

app.listen(PORT, () => {
  console.log(`Backend API listening on port ${PORT}`);
});
