# 🔮 Secreto – Social Video Chat Platform

A full-stack WebRTC video chat platform similar to Omegle, built with Node.js, PeerJS, Socket.IO, Supabase, and OpenAI.

---

## 🚀 Quick Start on Replit

1. **Import this project** into Replit (Node.js repl).

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Add your environment secrets** via Replit's Secrets panel (padlock icon):
   | Key | Value |
   |-----|-------|
   | `PORT` | `3000` |
   | `OPENAI_API_KEY` | Your OpenAI key (optional) |
   | `SUPABASE_URL` | Your Supabase project URL (optional) |
   | `SUPABASE_ANON_KEY` | Your Supabase anon key (optional) |

   > The app works **without** OpenAI and Supabase — it falls back to local icebreaker questions and skips rating persistence.

4. **Start the server:**
   ```bash
   npm start
   ```

5. Open the preview URL. Share it with a friend to test video calls!

---

## 📁 Project Structure

```
secreto-app/
├── public/
│   ├── index.html     # Main UI
│   ├── style.css      # Full dark theme styling
│   └── app.js         # All client-side WebRTC + UI logic
├── server/
│   └── server.js      # Express + PeerJS + Socket.IO + API routes
├── package.json
├── .env.example
└── README.md
```

---

## ✨ Features

| Feature | Status |
|---------|--------|
| P2P video/audio via PeerJS + WebRTC | ✅ |
| Secret code connection | ✅ |
| Random stranger matching | ✅ |
| Mood-based matching | ✅ |
| Text chat (data channel) | ✅ |
| File & image sharing | ✅ |
| Screen sharing | ✅ |
| Live reaction emojis | ✅ |
| Virtual background (CSS) | ✅ |
| Spotlight mode | ✅ |
| Shared whiteboard | ✅ |
| Watch YouTube together | ✅ |
| AI icebreaker questions (OpenAI) | ✅ |
| Reputation / safety score (Supabase) | ✅ |
| Secret compliment system | ✅ |
| Closed captions (Web Speech API) | ✅ |
| Accessibility (ARIA, keyboard nav) | ✅ |
| TURN server for NAT traversal | ✅ |
| Mobile responsive | ✅ |

---

## 🗄️ Supabase Setup (optional)

Run this SQL in your Supabase SQL editor to create the ratings table:

```sql
create table reputation_ratings (
  id           uuid primary key default gen_random_uuid(),
  rater_id     text not null,
  rated_id     text not null,
  kindness     integer check (kindness between 1 and 5),
  quality      integer check (quality  between 1 and 5),
  respectful   integer check (respectful between 1 and 5),
  overall      numeric(3,2),
  created_at   timestamptz default now()
);

-- Enable Row Level Security (anyone can insert/read for now)
alter table reputation_ratings enable row level security;
create policy "Anyone can insert" on reputation_ratings for insert with check (true);
create policy "Anyone can read"   on reputation_ratings for select using (true);
```

---

## 🔑 API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET`  | `/api/health` | Server health check |
| `GET`  | `/api/icebreaker?mood=happy` | Get AI icebreaker question |
| `POST` | `/api/reputation` | Save call rating |
| `GET`  | `/api/reputation/:userId` | Get user's average score |

---

## ♿ Accessibility

- Full keyboard navigation
- ARIA labels on all interactive elements
- Skip-to-content link
- Live regions for status updates
- High contrast mode: `Ctrl+Shift+H`
- Large text mode: `Ctrl+Shift+L`
- Closed captions via Web Speech API
- `Escape` key closes all modals

---

## 🛠️ Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript
- **Backend:** Node.js, Express
- **WebRTC:** PeerJS (hosted on our own server)
- **Real-time:** Socket.IO (for matching & signaling)
- **Database:** Supabase (PostgreSQL)
- **AI:** OpenAI GPT-3.5 (icebreakers)
- **TURN:** OpenRelay public TURN servers
