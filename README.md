# Personal Jarvis

A personal assistant and coach that you talk to like a person, powered by Claude (`claude-opus-5-5`).
It helps with your personal life, career, money, business, learning and motivation, and it remembers
what matters about you across conversations.

**One connected system.** A single Jarvis server holds your conversations, memory and goals. Your
laptop browser, your phone (installed as an app), and the terminal all talk to that same server, so
you can start a conversation on your laptop and pick it up on your phone.

## What it does (v1)

- **Human-like conversation.** Streams replies as they are written, asks clarifying questions when
  it matters, then commits to a recommendation and a next step.
- **Long-term memory.** Jarvis saves lasting facts about you (goals, preferences, people, work,
  money situation) on its own, and you can see and delete them under *What Jarvis remembers*.
  It refuses to store passwords, card numbers or ID numbers.
- **Coach modes.** Jarvis (all-round), Career coach, Money coach, Business operator, Learning tutor,
  Life & motivation. Switch any time; Jarvis keeps the context.
- **Goals.** Tracks goals with next steps and progress notes, and follows up on them.
- **Money log.** Tell it what you spent or earned; it keeps a simple ledger and summarises it
  before giving money advice (INR by default).
- **Live information.** Uses web search for anything time-sensitive (rates, rules, news, job market).
- **A talking 3D face.** On the talk screen Jarvis appears as a 3D woman with a headset in a
  holographic studio. Her mouth follows what she says, she blinks, looks at you and greets you with a
  namaste. With Azure Speech configured (below) she speaks with Microsoft's Indian English and Hindi
  neural voices and the lip-sync follows the voice exactly; without it she uses your device's voice and
  the lip-sync is estimated from the text. You can turn the face off in the Voice panel to save battery.
- **Voice.** Mic button for speech-to-text and a speaker toggle that reads replies aloud (in
  browsers that support it: Chrome on Android and desktop, Safari on iPhone and Mac).
- **Phone app.** Installs to your home screen and opens full screen like a normal app. On phones it
  opens on a talk screen: an animated Jarvis orb you tap to speak to, which listens, thinks and
  answers out loud (turn on *Hands-free* to keep the conversation going). Tap 💬 for the full chat.
  Each device stays signed in for 90 days.

## Quick start (on your laptop)

```bash
git clone https://github.com/mitrasharad-lab/Personal-Jarvis.git
cd Personal-Jarvis
python3 -m venv .venv && source .venv/bin/activate
pip install -e .
cp .env.example .env          # set JARVIS_USER_NAME, and optionally JARVIS_PASSWORD
ant auth login                # or set ANTHROPIC_API_KEY in .env
jarvis-web                    # open http://127.0.0.1:8000
```

`ant auth login` signs you in to a Claude Console account (separate from claude.ai) in the browser,
so there is no key to paste. If you'd rather use an API key, create one in the Claude Console and put
it in `.env` as `ANTHROPIC_API_KEY`.

Terminal chat: `jarvis` (commands: `/mode finance`, `/new`, `/memory`, `/goals`, `/quit`).

## Using it on phone and laptop (one connected system)

Run the server somewhere both devices can reach, then open its address on each device. Two ways:

### Option A: host it in the cloud (always on, recommended)

**Step-by-step for Railway: [docs/deploy-railway.md](docs/deploy-railway.md)** (`railway.toml` is included).
In general:

Use any host that runs a Docker image with a persistent volume (Railway, Fly.io, Render, a small
VPS, …). The included `Dockerfile` does the rest:

1. Create a service from this repository (it builds the `Dockerfile`).
2. Attach a persistent volume mounted at `/data` (your conversations and memory live there).
3. Set environment variables: `ANTHROPIC_API_KEY`, `JARVIS_PASSWORD` (required, use a long one),
   `JARVIS_USER_NAME`, and optionally `JARVIS_SECRET` (any long random string).
4. Open the HTTPS address it gives you on your laptop and phone and sign in.

The server refuses to start on a public address without `JARVIS_PASSWORD`.

### Option B: run it on your laptop and reach it privately with Tailscale (free)

1. Install [Tailscale](https://tailscale.com/) on your laptop and phone, signed in to the same account.
2. On the laptop, set `JARVIS_HOST=0.0.0.0` and `JARVIS_PASSWORD` in `.env`, then run `jarvis-web`.
3. On your phone, open `http://<laptop-tailscale-name>:8000`.

This costs nothing, but Jarvis is only reachable while the laptop is on.

### Install on your phone

- **iPhone (Safari):** Share → *Add to Home Screen*.
- **Android (Chrome):** menu → *Install app* / *Add to Home screen*.

### Terminal on another machine

```bash
JARVIS_SERVER_URL=https://your-jarvis.example.com JARVIS_PASSWORD=... jarvis
```

The terminal then shares the same history and memory as your phone and browser.

## Bring in your past Claude conversations

So you don't have to repeat yourself, Jarvis can read your whole claude.ai history once and keep what matters.

1. On claude.ai, open **Settings → Privacy → Export data**. You get an email with a link to a `.zip`;
   download it (the link expires after a day).
2. In Jarvis, open **Past Claude chats** in the menu and choose the `.zip`. Jarvis shows how many
   conversations it found and roughly what summarising them will cost in API credit, then you tap
   **Start import**.

Jarvis then sends the conversations to Claude in batches and writes, in the import folder
(`/data/claude-history` on Railway, `data/claude-history` locally; never in this repo):

- `profile.md`: who you are, what you're working towards and how you like to be helped
- `topics/*.md`: one organised file per area (career, money, business, health, personal, learning, tech, ...)
- `conversations.md`: every past conversation by month, with a one-line summary

It also loads up to 150 key facts into Jarvis's memory (replacing the ones from any earlier import, and
leaving memories Jarvis saved in chat alone), adds goals that still look active, and gives Jarvis a
`read_notes` tool to look up the details. You can read the notes or download them as a `.zip` from the
same screen. The uploaded export is deleted once it has been distilled. Every Claude result is cached,
so an interrupted import resumes without paying again for the finished parts.

From a terminal instead: `jarvis-import ~/Downloads/data-export.zip` (imports into the local
database), or add `--server https://your-jarvis.up.railway.app` to send it to the live app.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | (unset) | Claude API key, if you don't use `ant auth login` |
| `JARVIS_MODEL` | `claude-opus-5-5` | Claude model |
| `JARVIS_EFFORT` | `medium` | How hard Claude thinks: `low`, `medium`, `high`, `xhigh`, `max` |
| `JARVIS_USER_NAME` | `there` | What Jarvis calls you |
| `JARVIS_TIMEZONE` | `Asia/Kolkata` | Your time zone |
| `JARVIS_CURRENCY` | `INR` | Default currency for the money log |
| `JARVIS_DB_PATH` | `data/jarvis.db` | Where everything is stored (SQLite) |
| `JARVIS_WEB_SEARCH` | `true` | Allow web search |
| `JARVIS_PASSWORD` | (unset) | Turns on sign-in; required when hosting |
| `JARVIS_USERNAME` | (unset) | Optional username for sign-in from the terminal |
| `JARVIS_SECRET` | (unset) | Extra secret mixed into sign-in cookies |
| `JARVIS_HOST` / `JARVIS_PORT` | `127.0.0.1` / `8000` | Where the web server listens |
| `JARVIS_SERVER_URL` | (unset) | Makes the terminal client use a remote Jarvis server |
| `AZURE_SPEECH_KEY` | (unset) | Azure Speech key: natural Hindi + English voice with accurate lip-sync |
| `AZURE_SPEECH_REGION` | (unset) | Azure Speech region, e.g. `centralindia` |
| `JARVIS_VOICE_EN` | `en-IN-NeerjaNeural` | Azure voice for English replies |
| `JARVIS_VOICE_HI` | `hi-IN-SwaraNeural` | Azure voice for Hindi replies |

### Natural voice and accurate lip-sync (Azure Speech, free tier)

1. In the [Azure portal](https://portal.azure.com), create a **Speech** resource (Azure AI services →
   Speech). Choose the region *Central India* and the **Free F0** pricing tier, which includes 0.5 million
   characters of neural voice a month.
2. Open the resource → **Keys and Endpoint**, copy *Key 1* and the *Location/Region*.
3. Set `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` (on Railway: service → Variables) and redeploy.

The key stays on the server: the browser only gets a 10-minute token.

## How it works

- `jarvis/agent.py`: the conversation loop. Streams Claude's reply, runs tools, and saves each
  completed turn. History is append-only (mode switches and refreshed memory are added as new
  messages, never edits), which keeps prompt caching effective and Claude's reasoning valid
  between turns. If Claude declines a request, the API retries it on a fallback model
  (`fallbacks: "default"`).
- `jarvis/prompts.py`: Jarvis's persona and the coach modes. This is the place to tune its personality.
- `jarvis/tools.py`: memory, goals and money-log tools Claude can call, plus web search.
- `jarvis/db.py`: SQLite storage.
- `jarvis/server.py` + `jarvis/static/`: web app, sign-in, installable phone app.
- `jarvis/cli.py` + `jarvis/remote.py`: terminal chat, local or against your server.

Run the tests with `pip install -e '.[dev]' && pytest`.

## Privacy

Everything Jarvis remembers stays in your own SQLite database. Messages are sent to the Claude API
to generate replies. Don't paste secrets (passwords, OTPs, full card or account numbers).

## Ideas for next versions

- Google Calendar and Gmail: daily briefings, scheduling, inbox triage.
- Proactive check-ins: a morning plan and an evening reflection, sent as notifications.
- Voice conversation mode with natural text-to-speech.
- Importing bank statements into the money log.
- Smarter memory search (semantic search) as memories grow.
