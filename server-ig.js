require('dotenv').config();
const express = require('express');
const multer = require('multer');
const axios = require('axios');
const session = require('express-session');
const fs = require('fs');
const path = require('path');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3001;
const API_VERSION = process.env.INSTAGRAM_API_VERSION || 'v23.0';
const GRAPH_BASE = `https://graph.instagram.com/${API_VERSION}`;

const ACCESS_TOKEN = process.env.INSTAGRAM_ACCESS_TOKEN;
const ACCOUNT_ID = process.env.INSTAGRAM_ACCOUNT_ID;
const APP_PASSWORD = process.env.APP_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET || 'default-secret';

if (!ACCESS_TOKEN || !ACCOUNT_ID) {
  console.error('Missing INSTAGRAM_ACCESS_TOKEN or INSTAGRAM_ACCOUNT_ID in .env');
  console.error('Add the values you got from the Meta dashboard and restart the server.');
  process.exit(1);
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, httpOnly: true }
}));

const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    let ext = path.extname(file.originalname).toLowerCase() || '';
    if (ext === '.jfif' || ext === '.jpe') ext = '.jpg';
    if (file.mimetype === 'image/jpeg' && !['.jpg', '.jpeg'].includes(ext)) ext = '.jpg';
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`;
    cb(null, name);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image or video files are allowed'));
    }
  }
});

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function igGet(endpoint, params = {}) {
  return axios.get(`${GRAPH_BASE}${endpoint}`, {
    params: { ...params, access_token: ACCESS_TOKEN },
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}` }
  });
}

function igPost(endpoint, data) {
  const body = new URLSearchParams({ ...data, access_token: ACCESS_TOKEN });
  return axios.post(`${GRAPH_BASE}${endpoint}`, body, {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Bearer ${ACCESS_TOKEN}`
    }
  });
}

function igDelete(mediaId) {
  return axios.delete(`${GRAPH_BASE}/${mediaId}`, {
    params: { access_token: ACCESS_TOKEN },
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}` }
  });
}

app.use('/uploads', express.static(UPLOAD_DIR));

function requireAuth(req, res, next) {
  if (!APP_PASSWORD) return next();
  if (req.session && req.session.authenticated) return next();
  if (req.path.startsWith('/api/') || req.xhr || req.headers.accept === 'application/json') {
    return res.status(401).json({ error: 'Authentication required' });
  }
  res.redirect('/login');
}

app.get('/login', (req, res) => {
  res.send(`<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>Login - Instagram Poster</title><style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa}form{background:#fff;padding:24px;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.1);width:300px}h3{margin:0 0 16px}input{width:100%;margin:8px 0 16px;padding:10px;border:1px solid #dbdbdb;border-radius:4px;box-sizing:border-box}button{width:100%;padding:10px;background:#0095f6;color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:600}p{color:#ed4956}</style></head><body><form method='post' action='/login'><h3>Instagram Poster</h3><input type='password' name='password' placeholder='Password' required autocomplete='current-password'><button type='submit'>Log In</button>${req.query.error ? '<p>Incorrect password</p>' : ''}</form></body></html>`);
});

app.post('/login', (req, res) => {
  if (req.body && req.body.password === APP_PASSWORD) {
    req.session.authenticated = true;
    return res.redirect('/');
  }
  res.redirect('/login?error=1');
});

app.use(requireAuth);
app.use(express.static('public'));

app.get('/api/account', (req, res) => {
  res.json({ connected: true, account: { igId: ACCOUNT_ID, username: ACCOUNT_ID } });
});

app.post('/api/upload', upload.array('photos', 10), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'No media uploaded' });
  }
  const files = req.files.map(f => ({ filename: f.filename, type: f.mimetype }));
  res.json({ files });
});

async function waitForContainer(containerId, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    const { data } = await igGet(`/${containerId}`, { fields: 'status_code,status' });
    if (data.status_code === 'FINISHED') return;
    if (data.status_code === 'ERROR') {
      throw new Error(data.status || 'Container processing failed');
    }
    await delay(1500);
  }
  throw new Error('Timed out waiting for Instagram container to be ready');
}

function isVideo(type) {
  return type && type.startsWith('video/');
}

app.post('/api/post', async (req, res) => {
  const { files, caption = '' } = req.body;
  if (!Array.isArray(files) || files.length === 0) {
    return res.status(400).json({ error: 'No media selected' });
  }

  const baseUrl = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

  try {
    let creationId;

    if (files.length === 1) {
      const item = files[0];
      const url = `${baseUrl}/uploads/${encodeURIComponent(item.filename)}`;
      if (isVideo(item.type)) {
        const { data } = await igPost(`/${ACCOUNT_ID}/media`, {
          video_url: url,
          caption,
          media_type: 'REELS'
        });
        creationId = data.id;
        await waitForContainer(creationId, 60);
      } else {
        const { data } = await igPost(`/${ACCOUNT_ID}/media`, {
          image_url: url,
          caption,
          media_type: 'IMAGE'
        });
        creationId = data.id;
        await waitForContainer(creationId);
      }
    } else {
      const childIds = [];
      for (const item of files) {
        const url = `${baseUrl}/uploads/${encodeURIComponent(item.filename)}`;
        const post = {
          is_carousel_item: 'true',
          media_type: isVideo(item.type) ? 'VIDEO' : 'IMAGE'
        };
        post[isVideo(item.type) ? 'video_url' : 'image_url'] = url;
        const { data } = await igPost(`/${ACCOUNT_ID}/media`, post);
        await waitForContainer(data.id, isVideo(item.type) ? 60 : 20);
        childIds.push(data.id);
      }
      const { data } = await igPost(`/${ACCOUNT_ID}/media`, {
        media_type: 'CAROUSEL',
        children: childIds.join(','),
        caption
      });
      creationId = data.id;
      await waitForContainer(creationId, 60);
    }

    const { data: publishRes } = await igPost(`/${ACCOUNT_ID}/media_publish`, {
      creation_id: creationId
    });

    res.json({ success: true, id: publishRes.id });
  } catch (err) {
    const e = err.response?.data?.error;
    const msg = e?.error_user_msg || e?.error_user_title || e?.message || err.message;
    console.error('Post error:', err.response?.data || err.message);
    res.status(500).json({ error: msg });
  }
});

function formatErr(err) {
  const e = err.response?.data?.error;
  return e?.error_user_msg || e?.error_user_title || e?.message || err.message;
}

app.get('/api/posts', async (req, res) => {
  try {
    const { data } = await igGet(`/${ACCOUNT_ID}/media`, {
      fields: 'id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count'
    });
    res.json({ posts: data.data || [] });
  } catch (err) {
    console.error('List posts error:', err.response?.data || err.message);
    res.status(500).json({ error: formatErr(err) });
  }
});

app.delete('/api/posts/:id', async (req, res) => {
  try {
    await igDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete post error:', err.response?.data || err.message);
    res.status(500).json({ error: formatErr(err) });
  }
});

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: err.message || 'Server error' });
});

app.listen(PORT, () => {
  console.log(`Instagram poster server running on http://localhost:${PORT}`);
});
