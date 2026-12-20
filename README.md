# Listora

A shared shopping list for two people. Install it on both phones from the browser, pair once with a code, and every change syncs live between you. It also works offline in the shop and catches up when you're back online.

**Built with:** plain HTML, CSS and JavaScript (no build step), Firebase Firestore for sync, Firebase anonymous sign-in, a service worker for offline use, hosted on GitHub Pages.

## Features

- Several lists (Groceries, Household, Pharmacy, or your own)
- Items sorted by aisle automatically, with quantity, note and a "Need soon" flag
- Tick items into the cart, see who added and who got each item
- Filter by person or "Need soon", search, clear cart, undo deletes
- Pair with your partner by invite link or 10-character code; a third person can't join
- Works offline; installs to the home screen on Android and iPhone

## One-time setup

### 1. Create the Firebase project (free)

1. Go to <https://console.firebase.google.com> and tap **Create a project**. Name it `listora`. You can turn Google Analytics off.
2. **Sign-in:** open **Build › Authentication**, tap **Get started**, then on **Sign-in method** turn on **Anonymous** and save.
3. **Database:** open **Build › Firestore Database**, tap **Create database**, pick the location nearest to you, and choose **production mode**.
4. **Rules:** in Firestore, open the **Rules** tab, replace everything with the contents of [`firestore.rules`](firestore.rules), and tap **Publish**.
5. **Web app settings:** tap the gear › **Project settings**. Under **Your apps**, tap the web icon `</>`, name it `Listora` (leave Firebase Hosting unticked) and register it. Copy the `firebaseConfig` values it shows.
6. Put those values in [`firebase-config.js`](firebase-config.js) (or send them to Claude to do it).

The config values are safe to be public; the rules are what protect your data.

### 2. Turn on hosting

1. GitHub Pages is free for public repositories. Either make this repository public (**Settings › General › Danger zone › Change visibility**) or keep it private if you have GitHub Pro (free with the GitHub Student Developer Pack).
2. In **Settings › Pages**, set **Source** to **GitHub Actions**.
3. Every push to `main` deploys automatically. The app lives at **https://shahyd505-commits.github.io/listora/**.

### 3. Install on your phones

1. Open the link above in **Chrome** on Android.
2. Tap the **⋮** menu › **Add to Home screen** (or **Install app**).
3. Open Listora, enter your name and tap **Start a new shared list**.
4. Tap your initials (top right) › **Share invite link** and send it to your partner. They open it, enter their name and tap **Join**.

## Good to know

- Each phone signs in anonymously, so **clearing the app's data or uninstalling it** signs that phone out. To get back in, your partner opens Settings › **Remove** you, then you join again with the code.
- When you change app files, bump `VERSION` in `sw.js` so installed phones pick up the update.
