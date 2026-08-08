const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');

if (fs.existsSync(path.join(__dirname, '.env'))) {
  require('dotenv').config();
}

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.SESSION_SECRET || 'artist-store-secret-change-in-production';
const PLATFORM_COMMISSION = parseFloat(process.env.PLATFORM_COMMISSION || '0.05');

// Database mode: 'dynamo' for AWS/DynamoDB-Local, 'sqlite' for local dev
const DB_MODE = process.env.DB_MODE || 'sqlite';

let db = null; // SQLite
let docClient = null; // DynamoDB

if (DB_MODE === 'dynamo') {
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
  if (process.env.IS_AWS === 'true') {
    const client = new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' });
    docClient = DynamoDBDocumentClient.from(client);
  } else {
    const client = new DynamoDBClient({
      region: 'us-east-1',
      endpoint: 'http://localhost:8000',
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' }
    });
    docClient = DynamoDBDocumentClient.from(client);
  }
  console.log(`📦 DynamoDB mode ${process.env.IS_AWS === 'true' ? '(AWS)' : '(Local)'}`);
} else {
  const sqlite3 = require('sqlite3').verbose();
  const DB_FILE = process.env.SQLITE_FILE || path.join(__dirname, 'artist_store.db');
  db = new sqlite3.Database(DB_FILE, (err) => {
    if (err) console.error('DB error:', err.message);
    else console.log(`📦 SQLite: ${DB_FILE}`);
  });
}

// ===== UNIFIED DB HELPERS =====
async function dbGet(sql, params = []) {
  if (DB_MODE === 'dynamo') throw new Error('Use specific DynamoDB helpers for dynamo mode');
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
  });
}

const sqlite = {
  run: (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      err ? reject(err) : resolve({ changes: this.changes, lastID: this.lastID });
    });
  }),
  get: (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
  }),
  all: (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []));
  }),
};

async function initDB() {
  if (DB_MODE === 'dynamo') {
    console.log('✅ DynamoDB mode — table created via setup_aws.py or DynamoDB Local');
    return;
  }
  // SQLite
  await sqlite.run(`CREATE TABLE IF NOT EXISTS artists (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL, bio TEXT, approved INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await sqlite.run(`CREATE TABLE IF NOT EXISTS admin (
    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL
  )`);
  await sqlite.run(`CREATE TABLE IF NOT EXISTS artworks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, artist_id INTEGER,
    title TEXT NOT NULL, description TEXT, price REAL NOT NULL,
    image_url TEXT, art_type TEXT DEFAULT 'digital',
    stock INTEGER DEFAULT 0, downloads INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await sqlite.run(`CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT, artwork_id INTEGER,
    artist_id INTEGER, buyer_email TEXT, amount REAL, commission REAL,
    status TEXT DEFAULT 'pending', created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Seed admin
  const admin = await sqlite.get("SELECT * FROM admin WHERE username = 'admin'");
  if (!admin) {
    const hash = await bcrypt.hash('admin123', 10);
    await sqlite.run("INSERT INTO admin (username, password) VALUES ('admin', ?)", [hash]);
  }
  console.log('✅ SQLite initialized');
}

// ===== APP =====
const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: ['https://d2kubag5q65nlo.cloudfront.net', 'http://localhost:3000', 'http://54.90.154.6:3000', 'https://u05aaej3d1.execute-api.us-east-1.amazonaws.com'] }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(__dirname, 'uploads');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname.replace(/[^a-zA-Z0-9.]/g, '_'))
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

function signToken(id, role) {
  return jwt.sign({ id, role }, JWT_SECRET, { expiresIn: '7d' });
}

function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'No token' });
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Invalid token' }); }
}

function adminMiddleware(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

// ===== ROUTES =====

// Artist signup
app.post('/api/artists/signup', async (req, res) => {
  try {
    const { name, email, password, bio } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'Missing fields' });
    if (DB_MODE === 'dynamo') {
      const { PutCommand, GetCommand } = require('@aws-sdk/lib-dynamodb');
      const existing = await docClient.send(new GetCommand({ TableName: 'artist-store', Key: { pk: 'ARTIST', sk: email } }));
      if (existing.Item) return res.status(400).json({ error: 'Email already registered' });
      const id = Date.now().toString();
      const hash = await bcrypt.hash(password, 10);
      await docClient.send(new PutCommand({ TableName: 'artist-store', Item: { pk: 'ARTIST', sk: email, id, name, email, password: hash, bio: bio || '', approved: false, createdAt: new Date().toISOString(), gsi1pk: 'PENDING', gsi1sk: id } }));
      res.json({ message: 'Signup successful! Wait for admin approval.' });
    } else {
      const existing = await sqlite.get("SELECT * FROM artists WHERE email = ?", [email]);
      if (existing) return res.status(400).json({ error: 'Email already registered' });
      const hash = await bcrypt.hash(password, 10);
      await sqlite.run("INSERT INTO artists (name, email, password, bio) VALUES (?, ?, ?, ?)", [name, email, hash, bio || '']);
      res.json({ message: 'Signup successful! Wait for admin approval.' });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Artist login
app.post('/api/artists/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (DB_MODE === 'dynamo') {
      const { GetCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new GetCommand({ TableName: 'artist-store', Key: { pk: 'ARTIST', sk: email } }));
      if (!result.Item) return res.status(401).json({ error: 'Invalid credentials' });
      if (!result.Item.approved) return res.status(403).json({ error: 'Account pending approval' });
      const valid = await bcrypt.compare(password, result.Item.password);
      if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
      res.json({ message: 'Logged in', token: signToken(result.Item.id, 'artist'), artist: { id: result.Item.id, name: result.Item.name, email: result.Item.email, bio: result.Item.bio } });
    } else {
      const artist = await sqlite.get("SELECT * FROM artists WHERE email = ?", [email]);
      if (!artist) return res.status(401).json({ error: 'Invalid credentials' });
      if (!artist.approved) return res.status(403).json({ error: 'Account pending approval' });
      const valid = await bcrypt.compare(password, artist.password);
      if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
      res.json({ message: 'Logged in', token: signToken(artist.id, 'artist'), artist: { id: artist.id, name: artist.name, email: artist.email, bio: artist.bio } });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin login
app.post('/api/admin/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (DB_MODE === 'dynamo') {
      const { GetCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new GetCommand({ TableName: 'artist-store', Key: { pk: 'ADMIN', sk: username } }));
      if (!result.Item) return res.status(401).json({ error: 'Invalid credentials' });
      const valid = await bcrypt.compare(password, result.Item.password);
      if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
      res.json({ message: 'Admin logged in', token: signToken(result.Item.id, 'admin') });
    } else {
      const admin = await sqlite.get("SELECT * FROM admin WHERE username = ?", [username]);
      if (!admin) return res.status(401).json({ error: 'Invalid credentials' });
      const valid = await bcrypt.compare(password, admin.password);
      if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
      res.json({ message: 'Admin logged in', token: signToken(admin.id, 'admin') });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: pending artists
app.get('/api/admin/pending', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    if (DB_MODE === 'dynamo') {
      const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new QueryCommand({ TableName: 'artist-store', IndexName: 'GSI1', KeyConditionExpression: 'gsi1pk = :pk', ExpressionAttributeValues: { ':pk': 'PENDING' } }));
      res.json((result.Items || []).map(i => ({ id: i.id, name: i.name, email: i.email, bio: i.bio, createdAt: i.createdAt })));
    } else {
      const pending = await sqlite.all("SELECT id, name, email, bio, created_at FROM artists WHERE approved = 0");
      res.json(pending);
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: approve
app.post('/api/admin/approve/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    if (DB_MODE === 'dynamo') {
      const { QueryCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new QueryCommand({ TableName: 'artist-store', IndexName: 'GSI1', KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk = :sk', ExpressionAttributeValues: { ':pk': 'PENDING', ':sk': req.params.id } }));
      if (!result.Items || result.Items.length === 0) return res.status(404).json({ error: 'Not found' });
      const artist = result.Items[0];
      await docClient.send(new UpdateCommand({ TableName: 'artist-store', Key: { pk: 'ARTIST', sk: artist.sk }, UpdateExpression: 'SET approved = :a, gsi1pk = :g', ExpressionAttributeValues: { ':a': true, ':g': 'APPROVED' } }));
      res.json({ message: 'Artist approved' });
    } else {
      await sqlite.run("UPDATE artists SET approved = 1 WHERE id = ?", [req.params.id]);
      res.json({ message: 'Artist approved' });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: reject
app.post('/api/admin/reject/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    if (DB_MODE === 'dynamo') {
      const { QueryCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new QueryCommand({ TableName: 'artist-store', IndexName: 'GSI1', KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk = :sk', ExpressionAttributeValues: { ':pk': 'PENDING', ':sk': req.params.id } }));
      if (!result.Items || result.Items.length === 0) return res.status(404).json({ error: 'Not found' });
      await docClient.send(new DeleteCommand({ TableName: 'artist-store', Key: { pk: 'ARTIST', sk: result.Items[0].sk } }));
    } else {
      await sqlite.run("DELETE FROM artists WHERE id = ?", [req.params.id]);
    }
    res.json({ message: 'Artist rejected' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: stats
app.get('/api/admin/stats', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    let artists = 0, pending = 0, artworks = 0, sales = 0, revenue = 0, commission = 0;
    if (DB_MODE === 'dynamo') {
      const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new ScanCommand({ TableName: 'artist-store' }));
      for (const item of (result.Items || [])) {
        if (item.pk === 'ARTIST') { artists++; if (!item.approved) pending++; }
        if (item.pk === 'ARTWORK') artworks++;
        if (item.pk === 'SALE' && item.status === 'completed') { sales++; revenue += item.amount || 0; commission += item.commission || 0; }
      }
    } else {
      const a = await sqlite.get("SELECT COUNT(*) as c FROM artists WHERE approved = 1");
      const p = await sqlite.get("SELECT COUNT(*) as c FROM artists WHERE approved = 0");
      const w = await sqlite.get("SELECT COUNT(*) as c FROM artworks");
      const s = await sqlite.get("SELECT COUNT(*) as c, COALESCE(SUM(amount),0) as rev, COALESCE(SUM(commission),0) as com FROM sales WHERE status = 'completed'");
      artists = a.c; pending = p.c; artworks = w.c; sales = s.c; revenue = s.rev || 0; commission = s.com || 0;
    }
    res.json({ artists, pending, artworks, totalSales: sales, totalRevenue: revenue, totalCommission: commission });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin: all artists
app.get('/api/admin/artists', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    let artists = [];
    if (DB_MODE === 'dynamo') {
      const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new ScanCommand({ TableName: 'artist-store', FilterExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': 'ARTIST' } }));
      artists = (result.Items || []).map(a => ({ id: a.id, name: a.name, email: a.email, bio: a.bio, approved: a.approved, createdAt: a.createdAt }));
    } else {
      artists = await sqlite.all("SELECT id, name, email, bio, approved, created_at as createdAt FROM artists ORDER BY created_at DESC");
    }
    res.json(artists);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Artist: my profile
app.get('/api/artists/me', authMiddleware, async (req, res) => {
  try {
    let artist;
    if (DB_MODE === 'dynamo') {
      const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new ScanCommand({ TableName: 'artist-store', FilterExpression: 'pk = :p AND id = :id', ExpressionAttributeValues: { ':p': 'ARTIST', ':id': req.user.id } }));
      artist = result.Items?.[0];
    } else {
      artist = await sqlite.get("SELECT id, name, email, bio, approved, created_at FROM artists WHERE id = ?", [req.user.id]);
    }
    if (!artist) return res.status(404).json({ error: 'Not found' });
    res.json({ id: artist.id, name: artist.name, email: artist.email, bio: artist.bio, approved: artist.approved, createdAt: artist.createdAt || artist.created_at });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Artist: upload artwork
app.post('/api/artworks', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    const { title, description, price, art_type, stock } = req.body;
    if (!title || !price) return res.status(400).json({ error: 'Title and price required' });
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : '';
    const id = Date.now().toString();
    if (DB_MODE === 'dynamo') {
      const { PutCommand } = require('@aws-sdk/lib-dynamodb');
      await docClient.send(new PutCommand({ TableName: 'artist-store', Item: { pk: 'ARTWORK', sk: id, id, artistId: req.user.id, title, description: description || '', price: parseFloat(price), imageUrl, artType: art_type || 'digital', stock: parseInt(stock) || 0, downloads: 0, createdAt: new Date().toISOString(), gsi1pk: 'ARTIST#' + req.user.id, gsi1sk: id } }));
    } else {
      await sqlite.run("INSERT INTO artworks (artist_id, title, description, price, image_url, art_type, stock) VALUES (?, ?, ?, ?, ?, ?, ?)", [req.user.id, title, description || '', parseFloat(price), imageUrl, art_type || 'digital', parseInt(stock) || 0]);
    }
    res.json({ message: 'Artwork uploaded', id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Artist: my artworks
app.get('/api/artworks/mine', authMiddleware, async (req, res) => {
  try {
    if (DB_MODE === 'dynamo') {
      const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new QueryCommand({ TableName: 'artist-store', IndexName: 'GSI1', KeyConditionExpression: 'gsi1pk = :pk', ExpressionAttributeValues: { ':pk': 'ARTIST#' + req.user.id } }));
      res.json(result.Items || []);
    } else {
      res.json(await sqlite.all("SELECT * FROM artworks WHERE artist_id = ? ORDER BY created_at DESC", [req.user.id]));
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Artist: my sales
app.get('/api/sales/mine', authMiddleware, async (req, res) => {
  try {
    if (DB_MODE === 'dynamo') {
      const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new QueryCommand({ TableName: 'artist-store', IndexName: 'GSI1', KeyConditionExpression: 'gsi1pk = :pk', ExpressionAttributeValues: { ':pk': 'SALE#' + req.user.id } }));
      res.json(result.Items || []);
    } else {
      res.json(await sqlite.all("SELECT * FROM sales WHERE artist_id = ? ORDER BY created_at DESC", [req.user.id]));
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Public: artworks (approved artists only)
app.get('/api/public/artworks', async (req, res) => {
  try {
    if (DB_MODE === 'dynamo') {
      const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new ScanCommand({ TableName: 'artist-store' }));
      const approvedIds = new Set((result.Items || []).filter(i => i.pk === 'ARTIST' && i.approved).map(i => i.id));
      res.json((result.Items || []).filter(i => i.pk === 'ARTWORK' && approvedIds.has(i.artistId)));
    } else {
      const artists = await sqlite.all("SELECT id FROM artists WHERE approved = 1");
      const approvedIds = new Set(artists.map(a => a.id));
      const artworks = await sqlite.all("SELECT * FROM artworks ORDER BY created_at DESC");
      res.json(artworks.filter(a => approvedIds.has(a.artist_id)));
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Public: single artwork
app.get('/api/public/artworks/:id', async (req, res) => {
  try {
    let artwork;
    if (DB_MODE === 'dynamo') {
      const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new ScanCommand({ TableName: 'artist-store', FilterExpression: 'pk = :p AND id = :id', ExpressionAttributeValues: { ':p': 'ARTWORK', ':id': req.params.id } }));
      artwork = result.Items?.[0];
    } else {
      artwork = await sqlite.get("SELECT * FROM artworks WHERE id = ?", [req.params.id]);
    }
    if (!artwork) return res.status(404).json({ error: 'Not found' });
    res.json(artwork);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Public: artist profile
app.get('/api/public/artists/:id', async (req, res) => {
  try {
    let artist, artworks;
    if (DB_MODE === 'dynamo') {
      const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
      const result = await docClient.send(new ScanCommand({ TableName: 'artist-store', FilterExpression: 'pk = :p AND id = :id AND approved = :a', ExpressionAttributeValues: { ':p': 'ARTIST', ':id': req.params.id, ':a': true } }));
      artist = result.Items?.[0];
      if (!artist) return res.status(404).json({ error: 'Not found' });
      const aw = await docClient.send(new ScanCommand({ TableName: 'artist-store', IndexName: 'GSI1', KeyConditionExpression: 'gsi1pk = :pk', ExpressionAttributeValues: { ':pk': 'ARTIST#' + artist.id } }));
      artworks = aw.Items || [];
    } else {
      artist = await sqlite.get("SELECT id, name, bio FROM artists WHERE id = ? AND approved = 1", [req.params.id]);
      if (!artist) return res.status(404).json({ error: 'Not found' });
      artworks = await sqlite.all("SELECT * FROM artworks WHERE artist_id = ?", [req.params.id]);
    }
    res.json({ id: artist.id, name: artist.name, bio: artist.bio, artworks });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// SPA fallback (local only — Lambda is API-only)
app.use((req, res) => {
  if (process.env.IS_AWS === 'true') {
    return res.status(404).json({ error: 'Route not found' });
  }
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(publicIndex)) {
    res.sendFile(publicIndex);
  } else {
    res.status(200).json({ message: 'Artfolio API — Frontend served separately' });
  }
});

// Export for Lambda/serverless usage
module.exports = app;

// Start only if run directly (not imported)
if (require.main === module) {
  initDB().then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🎨 Artfolio running on http://localhost:${PORT}`);
      console.log(`   DB Mode: ${DB_MODE}`);
      console.log(`   Admin: admin / admin123`);
    });
  }).catch(err => { console.error('❌', err.message); process.exit(1); });
}
