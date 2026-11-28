# BeforeHi · Even G2

BeforeHi helps you prepare for a meeting and find people in a public event programme. A Fastify API and PostgreSQL worker prepare briefs with source links and share saved cards between linked Even G2 glasses and a Telegram Mini App. The offline demo contains three fictional conferences.

## Telegram Mini App

Open the test bot and choose **Open BeforeHi**. Continue without Calendar or Luma. In **Chat** type a name or question, or try the demo programme. Open a person or event to read the brief, ask follow-up questions, and save it for later under **Saved**.

Even and Telegram use the same phone interface. A new Even installation can complete onboarding, connect sources, chat, save events and manage notes with its own account. To share that work with Telegram, open **Settings → Glasses → Link in Telegram** in Even and confirm in Telegram. On two phones, choose **Use a code instead** in Even and **Enter a code from Even** in Telegram. The lenses also offer the conference directory.

On the lenses, hold to speak, release to submit, tap a list item to open it, and double-tap to go back. A search shows individual results. Say “save the first event” or open a result to read its Brief, manage Upcoming, dictate notes, or mark a meeting. In **About me & my goal**, choose a field and confirm the dictated text. The glasses can use this profile before linking Telegram.

Google Calendar uses optional read-only OAuth. Public Luma searches use the public programme and visible professional profiles. The demo programme and its primary source page are fictional.

See the [implementation and evaluation report](docs/beforehi-implementation-and-evals.md) for the two Terra runtimes, paired scenarios, results, and follow-up work.

## Running in the simulator

Use Node.js 24, npm and the official Even Hub simulator. In the project directory, install dependencies and start the local frontend.

```sh
npm ci
npm run dev
```

In a second terminal in the same directory, start the official simulator.

```sh
npm run sim
```

### Try the networking demo

For the offline conference demo, set `VITE_BEFOREHI_OFFLINE=1` when starting Vite or build the dedicated package with `npm run pack:g2 -- --offline`.

1. On the glasses, choose **Dev Systems Day**, open the conference, and scroll down to **Mira Lee**. The card shows Telegram, X, LinkedIn, an icebreaker question, and the planned booth location.
2. Tap to save the card. Tap again to open actions and choose **Mark as met**. To add a note, open actions and choose **Add a note**. Pick a suggested follow-up on the glasses or write your own note on the phone.
3. In the card actions, choose **Telegram draft**. The phone shows an editable message with the name, conference, and note. **Open Telegram** transfers the text to the messenger. The user confirms sending in Telegram itself.
4. If you're using the desktop simulator, click **Show QR code** and scan it with your phone. Enter a test recipient’s Telegram `@username` for a draft addressed to that person. Leave it blank to choose a chat in Telegram and include a link to the hackathon page.

| Control | Conference list | Card |
| --- | --- | --- |
| Up / Down | Select a conference | Previous / next person |
| Click | Open the conference | Save contact or open actions for a saved card |
| Double-tap | — | Switch between **All attendees** and **Saved contacts**; in a menu, go back one step |
| Press and hold, then release | — | Return to the conference list |

Saved contacts are grouped by conference. Saving a contact again does not create a duplicate. On the next launch at the same address, the list is available in the same simulator profile. A regular browser at [localhost:5173](http://localhost:5173/) lets you check the phone interface with its own local storage.

Open **Browse attendees** or **Browse matches** to jump to a card by name. On the glasses, find this option in the contact menu. Saving a note also saves the contact. Use **Mark as met** to record the introduction. Telegram drafts use an editable greeting and keep your notes in the contact card.

Use **Remove from saved** to remove a bookmark and **Unmark as met** on the glasses or **Undo met** on the phone to correct a meeting mark. The most recent removal can be undone while the conference is open.

In the conference list, tap the saved count to open that conference’s saved contacts. If you reload the companion while a search is running or waiting for an event choice, it returns to the same search. An unsaved note can be reopened after a reload in the same tab.

The card shows how the person was listed and any published schedule. Open **Public sources** on the phone to read the excerpts. On the glasses, use **Event context** in the contact menu and tap to open the sources on your phone.

Use **Edit goal** to search the same edition again. If a search yields no matches and the event has public profiles, you can browse up to ten of them in a separate list. To return to the goal results, use **Back to matches** on the phone or hold the touchpad on G2.

New search results include a **Goal check** on the phone and in **Event context** on G2. It shows which criteria have support in the available public details and which are unconfirmed.

In **Saved contacts**, open **Agenda** on the phone or **Saved agenda** in the G2 contact menu. Contacts are grouped by their published event slot. Tap a name to open its saved card.

## Live search

Follow [the live setup guide](docs/live-setup.md) to start the API and worker, configure providers, and build an Even Hub package. With the live service running, paste `https://luma.com/2a7wm1zs Find investors` into the phone search field. On the conference screen, hold to record, release to transcribe, and tap to search. You can edit the recognized text on the phone.

The service shares public event and profile evidence between searches. Each installation has a private profile, ranked lists, notes, and saved contacts. Clearing its browser storage removes its access token. Public event listings describe scheduled or self-announced participation.

Run `npm test`, `npm run typecheck:server`, and `npm run build`. Set `TEST_DATABASE_URL` to a test PostgreSQL database to include the isolated integration suite.

## Dependencies and provider APIs

BeforeHi uses the Even Hub SDK, Fastify, PostgreSQL via node-postgres, Cheerio, Vite, TypeScript, QRCode, ical.js (MPL-2.0) and CSV Parse (MIT). Telegram Bot API, Google Calendar, public Luma pages, Exa, GetXAPI, OpenAI Responses and Web Search, and Deepgram provide optional live integrations. A server-installed, isolated Codex CLI can use the same research tools with `gpt-6.1-terra`. People Data Labs is an optional professional-profile enrichment provider. Server credentials are loaded at runtime. The G2 package and Telegram assets contain only public client settings.

The MIT-licensed Even Hub SDK is included in the client bundle. The Even Hub CLI is a separately installed build tool, and the optional Codex CLI is a separately installed runtime. Dependency licenses and notices accompany their respective packages.

## Build-week provenance

The earliest commit in this repository is dated November 24, 2026. Mark reports that project work began during build week, which started November 23. Build-week work includes the G2 networking client and offline programme, the Luma event search, the shared Telegram and G2 meeting briefs, and the agent and evaluations described in this repository.
