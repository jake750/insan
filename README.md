# Insan · إنسان

Insan rewrites stiff or AI-sounding text so it reads like a person wrote it, and keeps the meaning exactly. It runs in your browser with your own model key: Claude by default, or any OpenAI-compatible endpoint, including a local model through Ollama.

- **Multi-pass engine.** It reads the text first (language, register, domain, protected items), rewrites it at sentence and paragraph level, checks the meaning and repairs any drift, then polishes away any AI tells a local check still finds.
- **Private by design.** No accounts, analytics, trackers, cookies, third-party fonts or CDNs. Your key and history stay in your browser. Panic wipe erases everything in one click.
- **Three languages, full RTL.** English (US/UK), French (France or Maghreb usage) and Arabic (MSA, or with a Tunisian, Egyptian or Gulf flavour). The interface is available in English, French and Arabic.

> **Tech choice:** Next.js (App Router) + TypeScript + Tailwind 4. It deploys to Vercel in one step, and it is the simplest way to ship the optional stateless proxy (one route handler) next to a static client app.

---

## Install (easiest)

**Windows (recommended):** download **`Insan-Setup-X.Y.Z.exe`** from the [latest release](https://github.com/jake750/insan/releases/latest) and run it. No Node.js, no internet and no admin rights needed. It installs into `%LOCALAPPDATA%\Programs\Insan`, adds Insan to the Start Menu (and the Desktop if you tick the box), and opens it in its own window (Edge, Chrome or Brave app mode; otherwise your default browser). It runs a small server on this computer only (http://127.0.0.1:3219). Your key, settings and history stay in that window's own profile inside the install folder, and *Uninstall* in Windows Settings → Apps removes them with the app. Windows SmartScreen may warn about an unknown publisher because the setup isn't code-signed: choose *More info → Run anyway*.

Build it yourself with `node scripts/build-pc.mjs` (needs [Inno Setup 6](https://jrsoftware.org/isinfo.php) for the `.exe`; without it you get the ready folder in `dist-pc/Insan`).

**From the source zip** (`Insan-X.Y.Z-pc.zip`) you need [Node.js](https://nodejs.org) 20.9 or newer. On Windows the installer offers to install it for you with `winget`.

**Windows, from the zip:** unzip, then double-click **`install-windows.cmd`**. It installs into `%LOCALAPPDATA%\Insan`, builds the app, and adds an **Insan** icon to the Desktop and the Start Menu (with *Stop Insan* and *Uninstall Insan* next to it). No admin rights needed.

**macOS / Linux:** unzip, then run `bash install-mac-linux.sh`. It installs into `~/.local/share/insan` and adds an `insan` command (`insan stop` stops it), plus a menu entry on Linux or `~/Applications/Insan.command` on macOS.

The first install downloads the dependencies once (a few minutes). After that the icon starts a small server on this computer only (http://localhost:3210) and opens it in your browser. From there you can also install it as an app from the browser's address bar. Uninstalling doesn't touch what the browser stored: use **Panic wipe** in Settings first if you want your key and history gone too.

## Run it locally (developers)

```bash
npm install
npm run dev
```

Open http://localhost:3210.

`npm install` copies the pdf.js worker into `public/` (`scripts/copy-pdf-worker.mjs`) so PDF import needs no CDN. If your npm blocks install scripts, run `node scripts/copy-pdf-worker.mjs` once.

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run build && npm start` | Production build and server |
| `npm test` | Engine, analysis and AI-detection unit tests (`tests/*.test.ts`) |
| `npm run typecheck` | TypeScript check |
| `npm run dev:phone` | Dev server reachable from your phone on the same Wi-Fi; prints the address and a QR code |
| `npm run native:build` | Static export for the native app (`.next-native/`) + `cap sync` |
| `npm run android:dev` | Android app with live reload from your computer |
| `npm run android:build` | Signed release APK + AAB |
| `npm run ios:open` | Static export, sync, open the Xcode project |
| `npm run check` | Typecheck + tests, quiet (prints only failures) |
| `npm run release [patch\|minor\|major]` | Bump every version file, commit, push to `main`; CI builds and publishes the release |
| `node scripts/contrast-check.mjs` | WCAG AA check of every text/background token pair, light and dark (`--hex` prints the sRGB values) |

## Add a model key

**Free, in about a minute (Gemini), without leaving Insan.** On first start the main screen has one button, **Get my free key**. Google AI Studio (https://aistudio.google.com/apikey) opens over the app (an in-app browser tab on Android/iOS, a popup window on a computer), you sign in with Google, press *Create API key* and *Copy*, and close the page. Insan reads the key from the clipboard as soon as you are back, checks it with one tiny request, saves it and is ready: nothing to type or paste. On a computer whose browser hasn't allowed clipboard reading yet, one tap on **Paste** does it. Pasting the key by hand still works. Insan starts with `gemini-flash-latest` and moves to the key's other free Gemini models when its daily limit is used up. On the free tier Google may use what you send to improve its models, so use a paid key or another provider for private text. Settings → *OpenAI-compatible* → *Gemini (free key)* sets up the same thing. Both key formats work: the `AQ.…` auth keys AI Studio has created since May 2026 and the older `AIza…` keys. Insan calls Google's own API (`x-goog-api-key`) and falls back to the OpenAI-compatible route if Google refuses the key there.

There is no keyless mode. The free keyless services we looked at protect browser access with a CAPTCHA (Cloudflare Turnstile), and Insan does not work around that.

For any other provider, open **Settings** (gear icon, or `Ctrl/⌘ + ,`).

**Claude (default)**
1. Create a key at https://console.anthropic.com.
2. Paste it into *API key*. Pick a model: `claude-opus-5-5` (default, best quality), `claude-sonnet-5-5`, `claude-haiku-5-5` (fastest and cheapest) or `claude-fable-5-2`.
3. *Effort* trades speed for care. Medium is the default.
4. Press **Test connection**.

The key is stored in `localStorage` only, or in `sessionStorage` if you turn off *Remember the key on this device*. It is sent only to `api.anthropic.com`, or to your proxy if you enable it.

**OpenAI-compatible / local**
Choose *OpenAI-compatible / local* and pick a preset: Ollama, LM Studio, OpenAI or OpenRouter. You can also type any `…/v1` base URL. Local endpoints need no key.

### Fully offline with Ollama

```bash
ollama pull qwen3.5:4b
ollama serve
```

Ollama accepts requests from `localhost` origins by default. If you serve Insan from another origin, allow it:

```bash
OLLAMA_ORIGINS="https://your-insan-domain" ollama serve
```

Keep *Turn off model "thinking"* on for reasoning models like Qwen: it is much faster on modest hardware. Once the app has loaded, the service worker serves it offline, so Insan with Ollama needs no network at all.

## Deploy (Vercel)

1. Push this folder to a Git repository.
2. On https://vercel.com, choose **Add New → Project**, import the repository and press **Deploy**. No configuration is needed.
3. Optional environment variables for the proxy:
   - `INSAN_PROXY_DISABLED=1` turns the proxy off completely.
   - `INSAN_PROXY_HOSTS=api.anthropic.com,api.openai.com` restricts which hosts it may reach. This is the allowlist, and only HTTPS hosts are allowed.
   - `INSAN_PROXY_RPM=60` sets the per-IP request limit per minute (default 60). Bodies over 2 MB are refused.

Any Node host works too: `npm run build && npm start`.

---

## How the engine works

```
src/
  engine/
    prompts.ts      ← every prompt, one guide per mode, AI-pattern lists. Tune here.
    pipeline.ts     ← analyse → chunk → rewrite (streamed, parallel) → verify → repair → polish → refine
    docx.ts         ← reads a .docx into rewritable text and writes the rewrite back into the same file
    style.ts        ← local style check that names leftover tells for the polish pass
    text.ts         ← language detection, protected items, paragraph-aware chunking
    providers.ts    ← Anthropic SDK (browser) + OpenAI-compatible streaming, error mapping
    doc.ts          ← sentence segments aligned to originals (accept / reject / undo)
    types.ts
  analysis/
    metrics.ts      ← local naturalness report (no network)
    sentences.ts    ← EN / FR / AR sentence splitter
  ui/               ← React components, i18n, store, history (IndexedDB), file import/export
  app/              ← Next.js shell, PWA icons, stateless proxy route
```

1. **Analyse.** The language is detected locally. Code, URLs, emails and citations such as `[3]` or `(Smith, 2020)` are swapped for opaque placeholders (`⟦P0⟧`), so the model never sees them and cannot alter them. A short model call returns the register, the domain, names and terms to keep, and terminology notes. Any "keep" item that is not literally in the source is dropped.
2. **Rewrite.** The text is split at paragraph boundaries. Fenced code stays whole and headings travel with the paragraph that follows them. Chunks are about 900 words for Claude and Gemini and 450 for other models (small local ones especially). Each chunk gets the same system prompt plus the last two rewritten paragraphs, so tone and terms stay consistent. Output streams live. Headings the model drops or mangles are put back by code (in Report / thesis mode they always stay as written), and a reply that mostly copies the source is asked for once more.
3. **Verify.** A local check confirms that every number (Arabic-Indic digits included), quotation, locked term and placeholder survived. A second model pass compares original and rewrite and reports anything *added*, *lost*, *changed* or *protected*.
4. **Repair.** If any issue is found, a minimal-edit repair pass fixes only those points. Whatever the local check still finds missing after repair is shown to you, never hidden. A badge after every rewrite says *Meaning kept*; tap it to see exactly what was found and fixed, what still needs your eye, and which numbers, names and quotes were checked.
5. **Polish.** Runs after repair, so the repair pass can't bring tells back. A local check (`src/engine/style.ts`, no network) looks at each rewritten part for stock phrases, stock connectors at the start of sentences, flat sentence rhythm (lengths that barely vary) and two sentences in a row starting with the same word. If it finds any, a short model call (at most two rounds) gets the exact list ("replace \"Moreover\"", "sentences are 15, 16, 15, 17 words: vary them") and fixes only those. The polished version is kept only if it keeps every placeholder, stays within 75–135% of the length loses no protected item and has fewer tells; otherwise the first rewrite stays. Turn it off in Tune → *Style polish*.
6. **Refine (target AI score).** When the whole text is done, it is scored by your model acting as a judge (sentence by sentence, about 100 sentences per call) plus any external detector you switched on. Paragraphs whose sentences still score above max(35, target + 20) are rewritten again with the reasons the judge gave, and each new paragraph is kept only if it lost no number, name, quote or protected item and stayed within 70–145% of its length. This repeats until the score is at or under the target (Tune → *Target AI score*, default 15%) or after 1–3 rounds. It is skipped for local models (too slow). No tool can promise a given score on Turnitin, Compilatio or GPTZero; this is the closest Insan can measure.

**Long documents.** Cloud models rewrite several parts at once (3 for Claude, OpenAI and OpenRouter, 2 for Gemini's free tier, 1 for a local model), so a 60-page report takes minutes, not an hour. When the provider answers with a rate limit, Insan waits what it asks (the countdown is shown) and continues by itself, one part at a time from then on; overloaded and network errors are retried with backoff. The screen stays on during the run, and the tab title says when it is done.

**Free Gemini limits.** Google counts free limits per model and per day (they renew at midnight in California, 9:00 in Tunis in winter). A free key gets few requests a day on each Flash model and many more on Flash-Lite, so Insan spreads the work (`src/engine/gemini-models.ts`): Flash models write (the chosen one first, then the other Flash models the key lists, newest first), Flash-Lite does the helper calls (analysis, meaning check, repair, polish, rating). A model that hits its daily limit rests until it renews and the next one continues on the same key; a busy minute moves to another Flash model or waits; an overloaded or missing model is skipped. Only families with a free tier are used as fallbacks. The refine pass sends up to five paragraphs per request. In the simulation in `tests/quota.test.ts` a 13,000-word report with two refine rounds takes 33 Flash and 49 Flash-Lite requests; 1.5.2 needed 152 on one model. A model you pick that isn't a Flash one does all the work itself, with the same fallbacks.

**Unfinished work.** Every finished part of a long text is saved on the device (IndexedDB) while the run is going. If everything is used up for the day, the app is closed or something fails, **Continue** (also after reopening, for a week) rewrites only what is missing, with any model. Left open after a daily limit, Insan continues by itself when it renews. The saved work is deleted when the rewrite finishes, when you discard it and by Panic wipe.

### Tuning the prompts

Open `src/engine/prompts.ts`:

- `MODE_GUIDES`: one paragraph per mode (15 modes).
- `REFINE_TASK` / `buildRefineUser()`: the refine pass that rewrites the paragraphs a detector still flags.
- `ARABIC_RULES`: MSA grammar, spelling and punctuation rules added whenever the output is Arabic (not for casual dialect).
- `POLISH_SYSTEM`: the targeted fix-up pass.
- `INTENSITY`: what each step of the Light touch → Full rewrite slider allows.
- `AI_PATTERNS`: machine-writing tells per language. Add the phrases you keep seeing.
- `buildRewriteSystem()`: assembles all of the above with the user's options.
- `ANALYZE_SYSTEM`, `VERIFY_SYSTEM`, `REPAIR_SYSTEM` and `buildAlternativesSystem()`: the other passes.

The local stock-phrase detector, which feeds the report and the highlighting, has its own list in `src/analysis/metrics.ts` (`AI_PHRASES`).

## Features

**Options**
- 15 modes: Standard, **Report / thesis** (PFE, mémoire, internship report: the student's own voice, first person plural for their own work, concrete tools and numbers, no textbook openings), Fluent, Academic, Formal, Casual, Creative, Simple, Expand, Shorten, Persuasive, Story, Technical, Marketing, Conversational.
- Intensity slider; tone sliders for formality, warmth, confidence and emotion; reading level from grade 6 to expert.
- Audience field; *Your style fingerprint*: paste some of your own writing once, the model writes a short profile of how you write (rhythm, words, punctuation, voice, plus a few excerpts), and every rewrite follows it. You can see, relearn, switch off or delete it.
- Language variant: EN US/UK, FR France/Maghreb, AR MSA/Tunisian/Egyptian/Gulf.
- Locked words, glossary (`original => preferred`), banned words, keep formatting, and the meaning check on or off.
- Presets: save and apply named option sets.

**Editor**
- Side-by-side panes with a diff view (removed text struck through, new text highlighted).
- Click any sentence to **Keep**, **Revert to original** (sentence alignment uses a DP over 1-1, 1-2 and 2-1 matches) or get **3 alternatives**.
- **3 versions of a paragraph** (layers icon next to each paragraph).
- Select text across sentences, then **Regenerate selection**.
- Undo/redo for every change; edit the whole output by hand.
- Word and character counts, reading time, length change in %.
- **Graduation reports in Word or PDF.** Drop or pick a .docx or .pdf (a 100-page report is fine). From Word, Insan keeps the table of contents, captions (*Figure 3.1…*, *Tableau…*, «الشكل…»), tables, equations, images, the cover page and the references section out of the rewrite, shows headings for context but never changes them, and after the rewrite **Download Word file** gives back *the same .docx*: your styles, numbering, headers and footers, figures, tables, footnotes and citation fields stay where they were, only the prose changes. (Inline bold/italic inside a rewritten paragraph is not kept.) If you edit the text after importing, the result is saved as a new Word file instead. From PDF, running headers and footers, page numbers and table-of-contents lines are removed, headings are found by font size, hyphenated words are joined and paragraphs continue across pages; scanned PDFs (images only) are refused with an explanation. In the phone app, files are handed to the share sheet (Save to Files, Drive, WhatsApp…) because WebViews can't download.
- Import of .txt and .md too. Export as copy, .txt, .md, .docx (author, app and date metadata removed) or PDF (through the browser's print engine, which gives correct Arabic shaping and RTL).
- **Regenerate** next to Copy rewrites the original again for a different version (the previous one stays reachable with Undo).
- Optional local history in IndexedDB (off until you turn it on in Settings), the 100 most recent conversions with their AI score before → after, search, delete and *Delete all history*.
- Command palette (`Ctrl/⌘ K`), dark/light/system theme, interface in EN/FR/AR, phone layout (see *On your phone*), installable PWA.

**Naturalness report** (local, shown before and after)
- Sentence rhythm line and length variety (coefficient of variation, also called "burstiness").
- Average sentence length, stock phrases (with in-text highlighting), repeated openers, passive voice (EN/FR) and word variety (MATTR).
- Readability: Flesch for EN, Kandel–Moles for FR, and an approximate measure for AR (no standard formula works on unvocalised Arabic, so the app labels it as approximate).
- It is presented as writing-quality feedback, not as a promise about any detector.

**Every state is designed:** empty input with one-click samples, no model connected, loading/streaming with stage steps (Reading → Rewriting part n of m → Checking meaning → Fixing drift), stopped (partial output kept), auth error, rate limit with a countdown and Retry, network/CORS errors with a shortcut to Settings, refusal, long and very long text notices.

## AI-detection score

Insan shows how AI-like a text reads, for the input and for the rewrite, as a percentage in three bands: **0–30 low**, **31–60 mixed**, **61–100 high**. It never claims certainty: a one-line disclaimer is always visible, and texts under 50 words are marked *unreliable*.

**Where you see it.** A card under the editor (desktop) or a compact pill with a small ring above the editor (phone) that opens the full report. With both texts scored the card shows two rings, *Input 86%* and *Output 32%*, with the change between them. Sentences are shaded by score (stronger shade = more AI-like); hover or long-press a sentence to see its score and the reason. The report lists every source and signal with a plain-language meaning and a tip, and has a threshold slider, the list of flagged sentences, **Re-humanize flagged sentences** (rewrites only sentences above the threshold, skips locked ones, then re-scores) and **Export report** (PDF with the text). *Auto-check after every rewrite* is in Settings → AI score. `Ctrl/⌘ ⇧ A` runs a check.

**Sources.** The score is the weighted average of the sources that answered. Failed sources are shown, never hidden.

| Source | Default | Weight | Where the text goes |
| --- | --- | --- | --- |
| Local statistics | always on | 1 | nowhere: runs in the page, works offline |
| LLM judge (your model key) | off | 1.5 | your model provider |
| GPTZero | off | 3 | api.gptzero.me |
| Sapling | off | 2 | api.sapling.ai |
| Originality.ai | off | 3 | api.originality.ai |
| Copyleaks | off | 3 | id.copyleaks.com, api.copyleaks.com |

External detectors need your own key (Settings → AI score; *Get a key* links to each site). Requests go straight from your device to the detector (through the stateless proxy if you enabled it, or through native HTTP in the Android/iOS app). Insan stores nothing.

**The local detector** (`src/detection/`) measures eight signals. Each is mapped to 0–1 between a "human" and an "AI" anchor, then weighted. Weights, anchors and word lists live in one documented file, [`src/detection/config.ts`](src/detection/config.ts):

| Signal | Weight | What it measures |
| --- | --- | --- |
| Clichés | 0.24 | stock phrases per 100 words (EN/FR/AR lists, editable in `src/analysis/metrics.ts`) |
| Burstiness | 0.20 | how much sentence length varies |
| Transitions | 0.16 | share of sentences opening with *Moreover*, *En outre*, *علاوة على ذلك*… |
| Hedging | 0.10 | *it is important to note*, *il convient de*, *تجدر الإشارة*… |
| Punctuation | 0.08 | variety of expressive punctuation (dashes, colons, questions, ؟ ؛ « ») |
| Openers | 0.06 | sentences starting with the same word |
| Paragraphs | 0.06 | how uniform paragraph lengths are |
| Word variety | 0.04 | moving-average type/token ratio |

Signals without enough material (for example paragraph uniformity with one paragraph) are dropped and the rest re-weighted. Arabic is folded (diacritics, tatweel, alef/ya forms) before matching, and sentence offsets stay RTL-safe. The LLM judge returns a score and a one-line reason per sentence in strict JSON (`src/detection/judge.ts`).

### Scores on test texts (local detector)

Raw AI = the built-in sample paragraph (typical ChatGPT style). Humanized = the same paragraph after Insan (outputs in `docs/samples/`). Human = public-domain prose (`tests/fixtures/`, sources in `SOURCES.md`).

| Language | Raw AI | Humanized | Human |
| --- | --- | --- | --- |
| English | 86 (high) | 32 (mixed) | 18 (low) |
| Français | 92 (high) | 45 (mixed) | 10 (low) |
| العربية | 77 (high) | 42 (mixed) | 0 (low) |

`npm test` pins the AI ≥ 61 and human ≤ 30 bands for all three languages. The LLM judge and external detectors were not run for this table (they need paid keys). The humanized outputs came from a small 4B local model; a stronger model should score lower.

## Keyboard shortcuts

| Action | Keys |
| --- | --- |
| Humanize / stop | `Ctrl/⌘ ↵`, `Esc` |
| Command palette | `Ctrl/⌘ K` |
| Diff view | `Ctrl/⌘ ⇧ D` |
| Copy output | `Ctrl/⌘ ⇧ C` |
| Check AI score | `Ctrl/⌘ ⇧ A` |
| Undo / redo (output) | `Ctrl/⌘ Z`, `Ctrl/⌘ ⇧ Z` |
| Settings | `Ctrl/⌘ ,` |
| Mode 1–9 | `Alt 1…9` |
| Shortcuts | `Ctrl/⌘ /` |

## Privacy

- No accounts, analytics, trackers or cookies. Fonts (IBM Plex Sans Arabic, Literata, Noto Naskh Arabic) are bundled from npm and served from the app itself.
- A strict Content-Security-Policy and `Referrer-Policy: no-referrer` apply. The app makes no requests except to the endpoint you choose.
- **Direct mode (default):** the browser calls the provider directly. For Claude, the official SDK runs with `dangerouslyAllowBrowser`, which is safe here because the key is your own.
- **Proxy mode:** `POST /api/proxy/*` forwards only the needed headers to an allowlisted HTTPS host and streams the reply back. It stores nothing, logs nothing and sets no cookies.
- The service worker caches only the app's own static files, never API traffic or your text.
- An unfinished long rewrite (its text, file and finished parts) stays in this browser's IndexedDB until it is finished or discarded, at most a week. Short texts are never stored.
- **Panic wipe** (Settings) erases the key, settings, presets, history, unfinished work (IndexedDB) and caches.
- AI detectors are off by default. One you turn on receives the text only when you press *Check AI %* (or after a rewrite if auto-check is on).
- Keys for OpenAI-compatible services are saved per endpoint, so switching between Gemini, OpenAI and OpenRouter keeps each key.
- In the Android/iOS app, keys are kept in the Android Keystore / iOS Keychain (`@aparajita/capacitor-secure-storage`), not in WebView storage.

## Theme

Ink and saffron. Every colour is an OKLCH token in `src/app/globals.css`. In light mode `--brand` is ink, `oklch(0.3 0.065 264)` (about `#1d2d4e`). In dark mode it becomes saffron, `oklch(0.78 0.15 76)` (about `#eea82f`), with ink text on it. The accent is a deeper saffron and is used sparingly. Neutrals sit at hue 262. The score scale runs blue → amber → rose. `node scripts/contrast-check.mjs` checks every text pair against WCAG AA in both themes. Icons, splash screens, `theme-color` and the Android resources use the same values.

**The mark** is the *living line*: it starts flat, like a machine, then moves with the uneven pulse of a person. A saffron dot marks where the pen touches down. The same path is used in `public/icon.svg`, the `Logo` component, the PNG icon route and the Android vector.

**Motion** follows the line. When the app opens, the pen dot lands and the line writes itself. While Insan rewrites, a saffron pulse runs along the logo, and the progress bar carries a beating pen tip. When the rewrite finishes, the logo gives one heartbeat. The sentence-rhythm strip in the report is the same kind of line, drawn from your sentence lengths. The PC starting page shows the line too. With *reduce motion* on, all of these stay still.

## On your phone

### Try it over Wi-Fi (no install)

```bash
npm run dev:phone
```

It starts the dev server on all network interfaces (`next dev -H 0.0.0.0`), prints your computer's local address (for example `http://192.168.1.20:3210`) and a QR code. Scan it with the phone camera. Phone and computer must be on the same Wi-Fi. On Windows, allow Node.js through the firewall for *private* networks when asked. To find the address by hand: `ipconfig` (Windows) or `ipconfig getifaddr en0` (macOS).

Below 768 px the app switches to a phone layout: Original / Rewrite / Diff tabs; a bottom action bar (Humanize, Check AI %, Copy, Share) that stays above the keyboard; options in a bottom sheet you can drag; the score as a pill that opens the report; and long-press on a sentence for alternatives, re-humanize or lock.

### Install as an app (PWA)

Service workers need HTTPS (or localhost), so install from your deployed site, not from the Wi-Fi address.

- **Android (Chrome):** an *Install* button appears in the header (or menu → *Install app*). Long-press the icon for *New rewrite* and *Check AI %*. Once installed, Insan appears in the Android share sheet: share text from any app and it lands in the input box.
- **iPhone (Safari):** Share → *Add to Home Screen*. The app shows these steps when it detects iOS. Splash screens are generated for current iPhone sizes.
- Offline, the app shell and the local detector keep working, and a banner says you are offline.

### Android app (Capacitor)

Requirements: Node 20.9+, **JDK 21 or newer** (Android Studio's bundled JDK works) and the Android SDK (install Android Studio once). If `JAVA_HOME` / `ANDROID_HOME` are not set, the scripts look for a JDK in `~/.jdks` and for the SDK in its default folder.

```bash
npm run android:dev
```

Live reload: the phone or emulator loads the dev server from your computer (same Wi-Fi).

```bash
npm run android:build
```

Signed release builds: `android/app/build/outputs/apk/release/app-release.apk` (install directly) and `android/app/build/outputs/bundle/release/app-release.aab` (Google Play). For a quick unsigned test build, run `npm run native:build`, then `./gradlew assembleDebug` inside `android/`, and install `android/app/build/outputs/apk/debug/app-debug.apk`.

The app is the same static UI (`CAP=1 next build` writes `.next-native/`, without the web-only proxy route). Native extras: model and detector calls through native HTTP (no CORS problems), keys in the Keystore, *Share → Insan* from any app (`ACTION_SEND text/plain`), *Humanize with Insan* in any app's text-selection menu (`ACTION_PROCESS_TEXT`: it rewrites the selection and puts it back in place, or offers to copy it when the app is read-only), native clipboard, haptics, violet status/navigation bars, adaptive icon and splash.

**Signing (once).** Keep the keystore file and its passwords safe: without them you can't publish updates to the same Play listing.

1. Create a keystore (`keytool` ships with the JDK). It asks for a password and your name or organisation:
   ```bash
   keytool -genkeypair -v -keystore android/insan-release.jks -alias insan -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Create `android/keystore.properties` (git-ignored, like the `.jks` file):
   ```properties
   storeFile=insan-release.jks
   storePassword=your-store-password
   keyAlias=insan
   keyPassword=your-key-password
   ```
3. Run `npm run android:build`. Without the properties file the build still runs, but the release APK is unsigned.

To install on your phone, either enable *Developer options → USB debugging*, connect it and run `adb install -r android/app/build/outputs/apk/release/app-release.apk`, or copy the APK to the phone and open it (allow *Install unknown apps* for your file manager).

### iOS app

The iOS project is in `ios/` (`npx cap add ios` has been run). On a Mac with Xcode 16+:

```bash
npm install
npm run ios:open
```

In Xcode, choose your team under *Signing & Capabilities*, pick a device and press Run. Keys go to the iOS Keychain. Receiving shared text on iOS needs a Share Extension target, which isn't included yet; sharing out works.

---

## Test samples (before / after)

These were produced by the app itself in a real browser, using the **local Ollama model `qwen3.5:4b`** (a 4-billion-parameter model on a modest laptop) with the meaning check on. Claude models produce noticeably better rewrites. These samples show the pipeline working end to end with the weakest supported setup. The figures come from the app's own naturalness report.

### English — Standard mode, intensity 3

**Before** (typical chatbot output)

> In today's fast-paced digital landscape, remote work has emerged as a pivotal shift in how organizations operate. It's important to note that this transformation is not just about location; it's about fundamentally reimagining collaboration, productivity, and work-life balance. Moreover, studies show that 68% of employees report higher satisfaction when given flexible arrangements.
>
> Furthermore, companies that leverage robust digital tools can foster a culture of trust and accountability. Additionally, remote work unlocks access to a diverse, global talent pool. However, it is crucial to acknowledge the challenges, such as isolation, communication gaps, and blurred boundaries.
>
> In conclusion, remote work is a multifaceted phenomenon that requires careful navigation. By embracing best practices, organizations can harness its full potential and thrive in the ever-evolving world of work.

**After**

> Remote work has become a major shift in how organizations run today's digital operations. It goes beyond simply changing locations; it involves completely rethinking collaboration, productivity, and balance between life and work. Data supports this: 68% of employees say they feel more satisfied when offered flexible schedules.
>
> Firms that adopt solid digital tools can build trust and accountability within their teams. At the same time, remote arrangements open doors to a wide, global workforce. That said, there are real hurdles, like isolation, communication breakdowns, and the line between work and home becoming fuzzy.
>
> Remote work is complex, requiring careful handling. When organizations apply proven methods, they can get the most out of this approach and succeed in a constantly shifting environment.

| Naturalness report | Before | After |
|---|---|---|
| Stock AI phrases found | 11 | 0 |
| Sentence length variety | 0.20 | 0.27 |
| Readability (Flesch) | 20 | 39 |
| Word variety | 90% | 93% |
| Words | 124 | 121 |
| Meaning check | — | passed |

The 68% figure was kept. The closing paragraph is still a little generic; a larger model does better there.

### Français — mode Académique, intensité 3

**Before** (typical chatbot output)

> Dans un monde en constante évolution, l'intelligence artificielle joue un rôle clé dans la transformation de l'éducation. Il est important de noter que cette révolution ne concerne pas seulement les outils, mais aussi la manière dont les élèves apprennent, collaborent et s'épanouissent. De plus, selon une étude de 2023, 45 % des enseignants utilisent déjà au moins un outil d'IA en classe.
>
> En outre, l'IA permet de personnaliser les parcours d'apprentissage, d'automatiser les tâches administratives et de favoriser l'inclusion. Par ailleurs, il convient de souligner les enjeux éthiques, tels que la protection des données, les biais algorithmiques et la dépendance technologique.
>
> En conclusion, l'intelligence artificielle représente un levier incontournable pour l'avenir de l'éducation. En adoptant une approche équilibrée, les établissements pourront tirer pleinement parti de son potentiel.

**After**

> L'intelligence artificielle joue aujourd'hui un rôle central dans la transformation du système éducatif, bien que cette évolution ne se limite pas à l'apport de nouveaux outils. Elle touche également aux modes d'apprentissage, de collaboration et de développement personnel des élèves. Un rapport publié en 2023 indique d'ailleurs que 45 % des enseignants font déjà usage d'au moins un dispositif lié à l'IA dans leurs cours.
>
> L'un des avantages majeurs réside dans la capacité de ces systèmes à adapter les parcours pédagogiques, à gérer des tâches administratives répétitives et à soutenir plus efficacement l'inclusion. Cependant, il n'y a pas lieu d'ignorer les défis soulevés par leur déploiement, notamment en matière de sécurité des données, de risques de biais algorithmiques ou de dépendance excessive aux technologies numériques.
>
> En somme, l'intelligence artificielle constitue un élément déterminant pour la suite du secteur éducatif. Une mise en œuvre rigoureuse permettrait aux établissements d'en tirer le meilleur parti sans compromettre les fondements de leur activité.

| Rapport de naturel | Avant | Après |
|---|---|---|
| Tournures IA repérées | 11 | 1 (« en somme ») |
| Variété de longueur des phrases | 0.23 | 0.28 |
| Lisibilité (Kandel–Moles) | 42 | 41 |
| Variété du vocabulaire | 86% | 88% |
| Mots | 126 | 158 (+25%, normal en mode académique) |
| Vérification du sens | — | réussie, 3 paragraphes conservés |

Honest note: the first French run (before two fixes) merged the three paragraphs into two and its repair pass put "De plus / Par ailleurs" back in. Two changes came out of that: a local paragraph-count check that triggers a repair, and a repair prompt that forbids re-introducing stock connectors. The run above is after those fixes. Also, "rapport" replaced "étude": close, but not identical. Always read the result.

### العربية — الوضع القياسي، الشدة 3

**Before** (typical chatbot output)

> في عالمنا المتسارع اليوم، يلعب التحول الرقمي دوراً محورياً في تشكيل مستقبل الشركات الصغيرة والمتوسطة. وتجدر الإشارة إلى أن هذا التحول لا يقتصر فقط على استخدام التكنولوجيا، بل يشمل أيضاً إعادة التفكير في نماذج العمل وطرق التواصل مع العملاء. وبحسب تقرير صدر عام 2024، فإن 60% من الشركات التي تبنّت حلولاً رقمية حققت نمواً في مبيعاتها.
>
> بالإضافة إلى ذلك، يساهم التحول الرقمي بشكل كبير في تحسين الكفاءة وخفض التكاليف وتعزيز القدرة التنافسية. علاوة على ذلك، يتيح الوصول إلى أسواق جديدة وشرائح أوسع من العملاء. ومن الجدير بالذكر أن هذا التحول يواجه تحديات عديدة، مثل نقص المهارات وضعف البنية التحتية ومخاوف الأمن السيبراني.
>
> ختاماً، يمكن القول إن التحول الرقمي لم يعد خياراً بل ضرورة حتمية. ومن خلال تبنّي استراتيجية واضحة، تستطيع الشركات أن تفتح آفاقاً واسعة للنمو والازدهار.

**After**

> في عصرنا المتسارع اليوم، يُعد التحول الرقمي محركاً أساسياً في رسم مستقبل شركات الصغيرة والمتوسطة. الأمر لا يتوقف عند مجرد تبني التقنيات الجديدة، بل يمتد إلى إعادة النظر في نماذج العمل وطرق التفاعل مع العملاء. وفقاً لتقرير صدر عام 2024، حققت 60% من الشركات التي اعتمدت حلولاً رقمية نمواً ملموساً في مبيعاتها.
>
> يساهم هذا التحول أيضاً في رفع كفاءة العمليات وخفض التكاليف، مما يعزز القدرة على المنافسة ويُمكّن الوصول إلى أسواق وجماهير عملاء جديدة. ومع ذلك، يبقى الطريق مليئاً بالعديد من التحديات، منها نقص الكوادر المؤهلة وضعف البنية التحتية ومخاوف الأمن السيبراني.
>
> باختصار، لم يعد التحول الرقمي خياراً بل ضرورة حتمية للنجاح. ويمكن للشركات أن تفتح آفاقاً واسعة للنمو والازدهار عبر اعتماد استراتيجيات واضحة تتسم بالوضوح والاتساق.

| تقرير الطبيعية | قبل | بعد |
|---|---|---|
| عبارات آلية مكرّرة | 8 | 1 («آفاقاً واسعة») |
| تنوّع أطوال الجمل | 0.23 | 0.23 |
| سهولة القراءة (تقريبية) | 79 | 77 |
| تنوّع المفردات | 93% | 97% |
| فحص المعنى | — | رُصد انحراف وأُصلح تلقائياً |

Honest note: the 4B model left a grammar slip ("شركات الصغيرة" should be "الشركات الصغيرة") and a redundant ending ("واضحة ... تتسم بالوضوح"). Sentence rhythm barely changed. Arabic is where a stronger model (Claude) makes the biggest difference.

### What the small model got wrong, and what that means

- In a short Casual-mode test, "the budget stayed under 12,000 euros" became "held firm at 12,000 euros". The number was kept, so the local check passed, and the 4B verifier missed the change of meaning. The meaning check reduces drift; it does not guarantee zero drift. Read the output before you use it.
- The naturalness report measures the text, not "detectability". Lower stock-phrase counts and more varied rhythm make writing read better; they are not a promise about any AI detector.

## Releases

`npm run release` (or `npm run release minor`) bumps the version in `package.json`, `package-lock.json`, Android (`versionName`, `versionCode`) and iOS, commits and pushes to `main`. The *Release* workflow then creates the `vX.Y.Z` GitHub release with:

- `Insan-X.Y.Z-android.apk` (and `.aab` for Google Play): install the APK on the phone directly.
- `Insan-X.Y.Z-pc.zip`: unzip, then double-click `install-windows.cmd` (or run `install-mac-linux.sh`).

**Signing in CI (once).** Without these secrets the workflow attaches a debug APK. The easiest way is one script that asks for a password (hidden), creates `android/insan-release.jks`, writes `android/keystore.properties` and uploads the three secrets with `gh`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-signing.ps1
```

It never replaces an existing key. Back up the `.jks` file and its password, because without them phones can't install updates over the app anymore. By hand instead: create the keystore (*Android app → Signing* above), then run in PowerShell from the project folder (values are read from your files, nothing is typed by hand):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("android\insan-release.jks")) | gh secret set ANDROID_KEYSTORE_BASE64
$p = @{}; Get-Content "android\keystore.properties" | ForEach-Object { if ($_ -match '^\s*(\w+)\s*=\s*(.*)$') { $p[$matches[1]] = $matches[2].Trim() } }; gh secret set ANDROID_KEYSTORE_PASSWORD --body $p.storePassword; gh secret set ANDROID_KEY_PASSWORD --body $p.keyPassword; "alias: " + $p.keyAlias
```

If the alias is not `insan`: `gh variable set ANDROID_KEY_ALIAS --body <alias>`. Every APK must be signed with the same key, or Android refuses to update over it.

### In-app updates

The app checks the latest GitHub release (`src/update/release.ts`; public API, no key) when it starts and again each time it comes back to the front (at most every 10 minutes). A newer version is downloaded quietly, its SHA-256 is checked against what GitHub lists, and a bar offers one tap: *Install*. On mobile data or with data saver on it asks before downloading. A failed download offers *Try again*. *Later* hides the bar for a day. *Settings → Updates → Check for updates* checks right away, even after *Later*.

- **Android (APK from GitHub):** `Insan-X.Y.Z-android.apk` is downloaded inside the app (`AppUpdatePlugin.java`); package, version and signing key are checked, then *Install* opens Android's installer. The first time, Android asks you to allow *Install unknown apps* for Insan; the install goes on when you come back. Versions 1.3.0 to 1.5.0 never showed the bar (a Capacitor plugin returned from an `async` function never resolves, see `nativePlugin()` in `src/native/index.ts`): install a newer APK over them once. Only this repository's release assets are downloaded, and Android only installs an APK signed with the same key, so a **signed release** (the secrets above) is required. Debug APKs from CI are signed with a different throwaway key on every run and cannot update each other. Installs from Google Play never show the bar, because Play updates them. Play does not allow the `REQUEST_INSTALL_PACKAGES` permission for an app like this, so remove it from the manifest before uploading an AAB there.
- **Windows (Insan-Setup):** the local server (`/api/update`, active only inside `InsanServer.exe`) downloads that release's `Insan-Setup-X.Y.Z.exe`; *Install* runs it silently. The setup replaces the app and starts the new server, and the open window reloads by itself.
- **Source-zip install:** the bar hands over the Windows setup file (or links to the release page on other systems).
- **Web (Vercel):** nothing to do, because every visit loads the latest build.
- **iOS:** no bar, because iOS doesn't allow installing apps from outside the App Store.
