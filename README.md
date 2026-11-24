# Conference networking · Even G2

Conference networking app for Even G2. Say the event and who you want to meet, review a shortlist on the glasses, and save contacts or notes. A live API and worker import public event evidence into PostgreSQL. The offline demo contains three fictional conferences.

## Running in the simulator

You need Node.js 22.12+ or 24 and npm. In the project directory, install the dependencies and start the local frontend.

```sh
npm ci
npm run dev
```

In a second terminal in the same directory, start the official simulator.

```sh
npm run sim
```

### Try the networking demo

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
