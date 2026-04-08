/**
 * server.js – Secreto Video Chat Backend
 * ─────────────────────────────────────────────────────────────────────
 * Handles:
 *  • Static file serving (public/)
 *  • PeerJS signaling server (built-in)
 *  • Socket.IO for random matching, mood matching, signaling
 *  • OpenAI API route for icebreaker question generation
 *  • Supabase routes for reputation scores
 * ─────────────────────────────────────────────────────────────────────
 */

require('dotenv').config();
const express    = require('express');
const http       = require('http');
const cors       = require('cors');
const path       = require('path');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const { ExpressPeerServer } = require('peer');

// ── Optional integrations (gracefully skip if keys not set) ──────────
let openai   = null;
let supabase = null;

if (process.env.OPENAI_API_KEY) {
  const OpenAI = require('openai');
  openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

if (process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY) {
  const { createClient } = require('@supabase/supabase-js');
  supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY
  );
}

// ── App Setup ────────────────────────────────────────────────────────
const app    = express();
const server = http.createServer(app);

app.use(cors());
app.use(express.json());

// Serve all files from /public as static assets
app.use(express.static(__dirname));

// ── PeerJS Server (handles WebRTC signaling) ──────────────────────────
// Clients connect to /peerjs route and PeerJS manages ICE negotiation
const peerServer = ExpressPeerServer(server, {
  debug: false,
  path: '/',
  allow_discovery: true,
});
app.use('/peerjs', peerServer);

peerServer.on('connection', (client) => {
  console.log(`[PeerJS] Client connected: ${client.getId()}`);
});
peerServer.on('disconnect', (client) => {
  console.log(`[PeerJS] Client disconnected: ${client.getId()}`);
});

// ── Socket.IO – Real-time matching + signaling ───────────────────────
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

/**
 * waitingPool: Map<socketId, { peerId, mood, tags, joinedAt }>
 * Stores users waiting for a random match.
 */
const waitingPool = new Map();

/**
 * activePairs: Map<socketId, socketId>
 * Maps each socket to its matched partner.
 */
const activePairs = new Map();

io.on('connection', (socket) => {
  console.log(`[Socket.IO] Connected: ${socket.id}`);

  // ── User joins the pool for random matching ─────────────────────
  socket.on('join-pool', ({ peerId, mood, tags }) => {
    console.log(`[Pool] ${socket.id} joined – mood: ${mood}`);

    // Remove from any previous waiting state
    waitingPool.delete(socket.id);

    // Try to find a compatible match immediately
    let matched = null;

    for (const [waitId, waitData] of waitingPool.entries()) {
      // Prefer same mood, fall back to any waiting user
      if (!matched || waitData.mood === mood) {
        matched = { id: waitId, data: waitData };
        if (waitData.mood === mood) break; // Perfect match found
      }
    }

    if (matched) {
      // Remove matched user from waiting pool
      waitingPool.delete(matched.id);

      // Register the pair
      activePairs.set(socket.id, matched.id);
      activePairs.set(matched.id, socket.id);

      // Tell each side about the other
      socket.emit('match-found', {
        partnerSocketId: matched.id,
        partnerPeerId:   matched.data.peerId,
        initiator:       true,   // this new joiner calls the waiting person
        mood:            matched.data.mood
      });

      io.to(matched.id).emit('match-found', {
        partnerSocketId: socket.id,
        partnerPeerId:   peerId,
        initiator:       false,
        mood
      });

      console.log(`[Match] Paired ${socket.id} <-> ${matched.id}`);
    } else {
      // No match yet – add to waiting pool
      waitingPool.set(socket.id, { peerId, mood, tags: tags || [], joinedAt: Date.now() });
      socket.emit('waiting-for-match');
      console.log(`[Pool] ${socket.id} waiting… pool size: ${waitingPool.size}`);
    }
  });

  // ── User skips current call – re-enter pool ─────────────────────
  socket.on('skip', ({ peerId, mood, tags }) => {
    // Notify current partner
    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('partner-skipped');
      activePairs.delete(partnerId);
    }
    activePairs.delete(socket.id);

    // Re-join pool
    waitingPool.set(socket.id, { peerId, mood: mood || 'any', tags: tags || [], joinedAt: Date.now() });
    socket.emit('waiting-for-match');
  });

  // ── Leave pool without matching ────────────────────────────────
  socket.on('leave-pool', () => {
    waitingPool.delete(socket.id);
    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('partner-left');
      activePairs.delete(partnerId);
    }
    activePairs.delete(socket.id);
  });

  // ── Relay signals for secret-code based data channel ─────────
  socket.on('signal', ({ to, data }) => {
    io.to(to).emit('signal', { from: socket.id, data });
  });

  // ── Relay secret compliment ────────────────────────────────────
  socket.on('secret-msg', ({ to, encryptedMsg }) => {
    io.to(to).emit('secret-msg', { from: socket.id, encryptedMsg });
  });

  // ── Relay reaction emoji ───────────────────────────────────────
  socket.on('reaction', ({ to, emoji }) => {
    io.to(to).emit('reaction', { from: socket.id, emoji });
  });

  // ── Disconnect cleanup ─────────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`[Socket.IO] Disconnected: ${socket.id}`);

    waitingPool.delete(socket.id);

    const partnerId = activePairs.get(socket.id);
    if (partnerId) {
      io.to(partnerId).emit('partner-left');
      activePairs.delete(partnerId);
    }
    activePairs.delete(socket.id);
  });
});

// ─────────────────────────────────────────────────────────────────────
//  REST API ROUTES
// ─────────────────────────────────────────────────────────────────────

/**
 * GET /api/icebreaker
 * Returns an AI-generated icebreaker question.
 * If OpenAI key not configured, returns a random local question.
 */
app.get('/api/icebreaker', async (req, res) => {
  const localQuestions = [
    "What's your dream travel destination?",
    "If you could learn any skill instantly, what would it be?",
    "What's the most interesting thing you've learned this week?",
    "If you could have dinner with anyone alive or dead, who would it be?",
    "What's a hobby you've always wanted to try?",
    "What's your favourite movie of all time and why?",
    "If you woke up with a superpower tomorrow, which would you choose?",
    "What's one thing you wish you'd been taught in school?",
    "What's the most spontaneous thing you've ever done?",
    "If you could live in any time period, when would it be?"
  ];

  try {
    if (openai) {
      const completion = await openai.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [
          {
            role: 'system',
            content: 'You generate fun, light-hearted conversation starter questions for strangers meeting for the first time over video chat. Return ONLY the question, no preamble or quotes.'
          },
          {
            role: 'user',
            content: `Generate a single creative icebreaker question. Mood context: ${req.query.mood || 'general'}. Keep it friendly and interesting.`
          }
        ],
        max_tokens: 80,
        temperature: 0.9
      });
      return res.json({ question: completion.choices[0].message.content.trim() });
    }
  } catch (err) {
    console.error('[OpenAI] Error:', err.message);
  }

  // Fallback to local list
  const q = localQuestions[Math.floor(Math.random() * localQuestions.length)];
  res.json({ question: q });
});

/**
 * POST /api/reputation
 * Saves a call rating to Supabase.
 * Body: { raterId, ratedId, kindness, quality, respectful }
 */
app.post('/api/reputation', async (req, res) => {
  const { raterId, ratedId, kindness, quality, respectful } = req.body;

  if (!raterId || !ratedId) {
    return res.status(400).json({ error: 'raterId and ratedId required' });
  }

  const overall = ((kindness + quality + respectful) / 3).toFixed(2);

  try {
    if (supabase) {
      const { data, error } = await supabase
        .from('reputation_ratings')
        .insert([{ rater_id: raterId, rated_id: ratedId, kindness, quality, respectful, overall }]);

      if (error) throw error;
      return res.json({ success: true, overall, data });
    }
    // No Supabase configured – just acknowledge
    res.json({ success: true, overall, note: 'Supabase not configured – rating not persisted' });
  } catch (err) {
    console.error('[Supabase] Error:', err.message);
    res.status(500).json({ error: 'Failed to save rating' });
  }
});

/**
 * GET /api/reputation/:userId
 * Retrieves the average reputation score for a user.
 */
app.get('/api/reputation/:userId', async (req, res) => {
  const { userId } = req.params;

  try {
    if (supabase) {
      const { data, error } = await supabase
        .from('reputation_ratings')
        .select('kindness, quality, respectful, overall')
        .eq('rated_id', userId);

      if (error) throw error;

      if (!data || data.length === 0) {
        return res.json({ userId, averageScore: null, totalRatings: 0 });
      }

      const avg = (data.reduce((sum, r) => sum + parseFloat(r.overall), 0) / data.length).toFixed(2);
      return res.json({ userId, averageScore: parseFloat(avg), totalRatings: data.length });
    }
    res.json({ userId, averageScore: null, totalRatings: 0, note: 'Supabase not configured' });
  } catch (err) {
    console.error('[Supabase] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch reputation' });
  }
});

/**
 * GET /api/health
 * Health check endpoint.
 */
app.get('/api/health', (req, res) => {
  res.json({
    status:    'ok',
    uptime:    process.uptime(),
    openai:    !!openai,
    supabase:  !!supabase,
    poolSize:  waitingPool.size
  });
});

// ── Catch-all: serve index.html for any unmatched GET ───────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ── Start Server ─────────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`\n🚀 Secreto server running on port ${PORT}`);
  console.log(`   http://localhost:${PORT}`);
  console.log(`   OpenAI  : ${openai   ? '✅ connected' : '⚠️  not configured (using local questions)'}`);
  console.log(`   Supabase: ${supabase ? '✅ connected' : '⚠️  not configured (ratings not persisted)'}\n`);
});
