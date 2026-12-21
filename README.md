# Odd One Out — GitHub Pages Edition

A clean, zero-bloat social deduction party game playable **online via private room code** (serverless WebRTC via PeerJS) and **offline via Pass & Play**.

## Deploy to GitHub Pages (1 Minute)
1. Unzip `OddOneOut-GitHubPages.zip`.
2. Create a new GitHub repository and upload the 5 files (`index.html`, `style.css`, `app.js`, `questions.js`, `README.md`) directly to the **root** of the repo.
3. Go to **Settings → Pages → Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` (or `master`) / `/ (root)` → click **Save**.
4. Wait ~30–60 seconds and open your live URL (`https://YOUR_USERNAME.github.io/YOUR_REPO/`).

## Features
- **Private Online Rooms:** Create a room to get a 4-letter code + one-tap invite link (`?room=XXXX`), optional Room PIN, and a Lock Room toggle.
- **Cheat-Proof Sync:** Host sends each player only their own question; the Imposter and their question stay hidden until the Reveal.
- **Pass & Play Mode:** 3–12 players on one device with privacy handoff screens, timer, and optional scoreboard.
- **360 Handcrafted Question Pairs** across 6 categories, matched by answer format and plausible range.
