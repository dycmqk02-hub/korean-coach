Erun's Korean Coaching — PC version
=========================

A 30-minute Korean speaking coach for adult learners (18+).
Talk 15 min → correction & pronunciation 10 min → quiz 5 min, with scores saved in your browser.

Files
- index.html : page layout
- style.css  : design
- data.js    : 180 chapters (3 levels × 3 courses × 20)
- app.js     : app logic (conversation, correction, pronunciation, quiz, scores, news, settings)

You need
1. Chrome or Edge (for speech recognition)
2. A Gemini API key — free at https://aistudio.google.com/apikey
3. A microphone
4. A Korean voice on your PC (Windows: Settings › Time & language › Speech › add Korean)

How to open (pick one)
A. VS Code + Live Server: open this folder, right-click index.html → "Open with Live Server".
B. Python: in this folder run  python -m http.server 8000 --bind 127.0.0.1  and open http://localhost:8000
C. GitHub Pages: upload the files and open the https link.
(Double-clicking index.html may block the microphone.)

First steps
1. Settings → paste your Gemini API key → Save → Test connection
2. Choose a Korean voice and press "Test the voice"
3. Settings › My job or field → describe your work (or "University student, business major") → Save and build my chapters
4. Home → Start a 30-min session

Courses
- Daily Conversation: real situations of life in Korea (café, subway, clinic, bank, immigration office…)
- Small Talk: 3 stories from today's Korean news + 17 small-talk topics
- Business Korean / Academic Korean: 20 chapters built for your job or major

Today's news
- Gemini searches once a day with Google Search, using major Korean outlets first
  (Yonhap, KBS, MBC, SBS, YTN, Korea JoongAng Daily, JoongAng Ilbo, Dong-A Ilbo, Hankyoreh, Kyunghyang, Hankook Ilbo).
- For the same story it prefers the news agency (Yonhap) or a public broadcaster (KBS, MBC).
- Summaries are in easy Korean with an English translation. They are written by AI and may contain mistakes.

Privacy
- Your conversation and recordings are sent to the Google Gemini API. With a free-tier key Google may use them
  to improve its services, so do not say real names, company names or real amounts.
- Records and your API key are saved only in this browser. Use Settings › Export records to back them up.
- This app is for adults 18 and over (Gemini API terms).

Copyright © 2026 Erun Education Inc. All rights reserved.
