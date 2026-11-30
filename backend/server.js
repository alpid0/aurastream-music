const express = require('express');
const cors = require('cors');
const { createClient } = require('redis');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 4000;
const YT_API_KEY = process.env.YOUTUBE_API_KEY || '';
const REDIS_URL = process.env.REDIS_URL || 'redis://redis:6379';

const redis = createClient({
  url: REDIS_URL,
  socket: { reconnectStrategy: false }
});
redis.on('error', () => {});

(async () => {
  try {
    await redis.connect();
    console.log('Connected to Redis cache');
  } catch {
    console.log('Running without Redis cache (local fallback)');
  }
})();

// Health check for Kubernetes probes
app.get('/api/health', (_, res) => res.json({ status: 'ok' }));

// Unified Search: Audius (direct 320kbps MP3) + YouTube Data API v3 (Bollywood/Global)
app.get('/api/search', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ tracks: [] });

  const cacheKey = `search:${q.toLowerCase()}`;
  if (redis.isOpen) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) return res.json(JSON.parse(cached));
    } catch {}
  }

  const tracks = [];

  // 1. Audius Public API (No API key required, direct stream URLs)
  try {
    const audiusRes = await fetch(
      `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&limit=8`,
      { headers: { Accept: 'application/json' } }
    );
    const audiusData = await audiusRes.json();
    (audiusData.data || []).forEach((t) => {
      tracks.push({
        id: `audius-${t.id}`,
        title: t.title,
        artist: t.user?.name || 'Independent Artist',
        cover: t.artwork?.['480x480'] || t.artwork?.['150x150'] || '',
        source: 'audius',
        streamUrl: `https://api.audius.co/v1/tracks/${t.id}/stream`,
        duration: t.duration || 180
      });
    });
  } catch (err) {
    console.error('Audius error:', err.message);
  }

  // 2. YouTube Data API v3 (Bollywood, Punjabi, & Official Releases)
  if (YT_API_KEY) {
    try {
      const ytRes = await fetch(
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=10&q=${encodeURIComponent(q)}&key=${YT_API_KEY}`
      );
      const ytData = await ytRes.json();
      (ytData.items || []).forEach((item) => {
        tracks.push({
          id: `yt-${item.id.videoId}`,
          title: item.snippet.title,
          artist: item.snippet.channelTitle,
          cover: item.snippet.thumbnails?.high?.url || item.snippet.thumbnails?.default?.url || '',
          source: 'youtube',
          videoId: item.id.videoId,
          duration: 210
        });
      });
    } catch (err) {
      console.error('YouTube error:', err.message);
    }
  }

  const payload = { tracks };
  if (redis.isOpen && tracks.length > 0) {
    try {
      await redis.setEx(cacheKey, 86400, JSON.stringify(payload));
    } catch {}
  }

  res.json(payload);
});

app.listen(PORT, () => console.log(`AuraStream Backend listening on port ${PORT}`));
