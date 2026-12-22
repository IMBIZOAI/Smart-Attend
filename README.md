# Register: online lecture attendance

Online attendance for large lecture groups (100+ students). The lecturer shows a QR code and a 6-character code that change every 30 seconds. Students sign in and check in from their own phones. The lecturer sees a live count and a ranked list of students at risk of falling behind.

## Judge test accounts
| Role | Login | Password |
| --- | --- | --- |
| Lecturer | `lecturer@demo.ac.za` | `lecturer123` |
| Student | `S2026-0001` (at risk) or any `S2026-0001` to `S2026-0124` | `student123` |

Demo flow: sign in as the lecturer in one browser, sign in as a student in another, type the code shown by the lecturer, and watch the count go up.

## Stack
Node.js 22.13+ (built-in `node:sqlite`, no npm dependencies), SQLite, plain HTML/CSS/JS front-end, `qrcodejs` from cdnjs for the QR image.

## Run locally
```
cp .env.example .env     # then export the variables, or set them in your host
npm start                # http://localhost:3000
npm test                 # API tests: auth, roles, code expiry, double check-in, risk ranking
```
The first start seeds 1 lecturer, 124 students, 9 past lectures and 1 live lecture.

## Deploy (Render or Railway)
Create a Node web service from this repo. Build command: none. Start command: `npm start`. Set `CODE_SECRET` to a long random string. Attach a persistent disk and point `DB_PATH` at it, otherwise the database resets on each deploy.

## How it works
- **Rotating codes:** `HMAC-SHA256(secret, lectureId:30s-window)` gives the code. The server accepts the current and previous window, so a shared photo stops working within about a minute. Nothing about the code is stored.
- **One check-in per student:** `PRIMARY KEY (lecture_id, student_id)` makes double check-ins impossible at the database level.
- **Access control:** every endpoint checks the session token and role on the server. Students cannot read the code, the live count or the risk list (403).
- **Passwords:** scrypt with a per-user salt. Login is limited to 10 attempts per minute per IP.
- **At-risk score:** from attendance %, consecutive misses and the drop between the first and second half of the semester. 60 and above is high risk, 35 to 59 is on watch.

## Known limitations
- Codes prove a student has the code, not that they are in the venue. A student could message the code to a friend within the 30-second window.
- The demo students share one password. A real rollout would use the university login.
- Rate limiting is per process and in memory.
