require('dotenv').config();
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3001;
const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION || 'v22.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

const META_APP_ID = process.env.META_APP_ID;
const META_APP_SECRET = process.env.META_APP_SECRET;
const PUBLIC_URL = process.env.PUBLIC_URL;

if (!META_APP_ID || !META_APP_SECRET || !PUBLIC_URL) {
  console.error('Missing META_APP_ID, META_APP_SECRET, or PUBLIC_URL in .env');
  console.error('Create .env based on .env.example and fill in your Meta app details.');
  process.exit(1);
}

const REDIRECT_URI = `${process.env.PUBLIC_URL || `http://localhost:${PORT}`}/auth/callback`;

app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret',
  resave: false,
  saveUninitialized: false
}));

const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '';
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`;
    cb(null, name);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  }
});

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function graphGet(endpoint, params) {
  return axios.get(`${GRAPH_BASE}${endpoint}`, { params });
}

function graphPost(endpoint, data) {
  return axios.post(`${GRAPH_BASE}${endpoint}`, new URLSearchParams(data), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
  });
}

// Public URLs for uploaded images
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static('public'));

// Start Meta OAuth
app.get('/auth/facebook', (req, res) => {
  const scope = [
    'instagram_basic',
    'instagram_content_publish',
    'pages_show_list',
    'pages_read_engagement'
  ].join(',');
  const url = `https://www.facebook.com/${GRAPH_API_VERSION}/dialog/oauth?client_id=${META_APP_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=${encodeURIComponent(scope)}&response_type=code`;
  res.redirect(url);
});

// OAuth callback
app.get('/auth/callback', async (req, res) => {
  const { code, error, error_reason, error_description } = req.query;
  if (error) {
    console.error('OAuth error:', error, error_reason, error_description);
    return res.redirect('/?error=oauth');
  }
  try {
    const tokenRes = await axios.get('https://graph.facebook.com/oauth/access_token', {
      params: {
        client_id: META_APP_ID,
        client_secret: META_APP_SECRET,
        redirect_uri: REDIRECT_URI,
        code
      }
    });
    const accessToken = tokenRes.data.access_token;

    const pagesRes = await graphGet('/me/accounts', {
      access_token: accessToken,
      fields: 'instagram_business_account{id,username},name'
    });

    const accounts = [];
    for (const page of pagesRes.data.data || []) {
      if (page.instagram_business_account) {
        accounts.push({
          pageId: page.id,
          pageName: page.name,
          igId: page.instagram_business_account.id,
          username: page.instagram_business_account.username
        });
      }
    }

    if (accounts.length === 0) {
      return res.redirect('/?error=no_business_account');
    }

    req.session.accessToken = accessToken;
    req.session.accounts = accounts;
    req.session.account = accounts[0];
    return res.redirect('/');
  } catch (err) {
    console.error('Callback error:', err.response?.data || err.message);
    return res.redirect('/?error=callback');
  }
});

app.get('/auth/logout', (req, res) => {
  req.session.destroy();
  res.redirect('/');
});

app.get('/api/account', (req, res) => {
  if (!req.session.account) return res.status(401).json({ connected: false });
  res.json({ connected: true, account: req.session.account });
});

app.post('/api/upload', upload.array('photos', 10), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'No photos uploaded' });
  }
  const files = req.files.map(f => f.filename);
  res.json({ files });
});

async function waitForContainer(igId, containerId, accessToken, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    const { data } = await graphGet(`/${containerId}`, {
      access_token: accessToken,
      fields: 'status_code,status'
    });
    if (data.status_code === 'FINISHED') return;
    if (data.status_code === 'ERROR') {
      throw new Error(data.status || 'Container processing failed');
    }
    await delay(1500);
  }
  throw new Error('Timed out waiting for Instagram container to be ready');
}

app.post('/api/post', async (req, res) => {
  if (!req.session.account) return res.status(401).json({ error: 'Not connected' });
  const { files, caption = '' } = req.body;
  if (!Array.isArray(files) || files.length === 0) {
    return res.status(400).json({ error: 'No photos selected' });
  }

  const accessToken = req.session.accessToken;
  const igId = req.session.account.igId;
  const baseUrl = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

  try {
    const imageUrls = files.map(name => `${baseUrl}/uploads/${encodeURIComponent(name)}`);
    let creationId;

    if (imageUrls.length === 1) {
      const { data } = await graphPost(`/${igId}/media`, {
        image_url: imageUrls[0],
        caption,
        access_token: accessToken
      });
      creationId = data.id;
      await waitForContainer(igId, creationId, accessToken);
    } else {
      const childIds = [];
      for (const url of imageUrls) {
        const { data } = await graphPost(`/${igId}/media`, {
          is_carousel_item: 'true',
          image_url: url,
          access_token: accessToken
        });
        await waitForContainer(igId, data.id, accessToken);
        childIds.push(data.id);
      }
      const { data } = await graphPost(`/${igId}/media`, {
        media_type: 'CAROUSEL',
        children: childIds.join(','),
        caption,
        access_token: accessToken
      });
      creationId = data.id;
      await waitForContainer(igId, creationId, accessToken);
    }

    const { data: publishRes } = await graphPost(`/${igId}/media_publish`, {
      creation_id: creationId,
      access_token: accessToken
    });

    res.json({ success: true, id: publishRes.id });
  } catch (err) {
    const msg = err.response?.data?.error?.message || err.message;
    console.error('Post error:', err.response?.data || err.message);
    res.status(500).json({ error: msg });
  }
});

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: err.message || 'Server error' });
});

app.listen(PORT, () => {
  console.log(`Instagram poster server running on http://localhost:${PORT}`);
  console.log(`Make sure PUBLIC_URL is set to a public HTTPS URL (use ngrok for local dev).`);
});
