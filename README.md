# HanziGate 汉字门

An Android app that puts a short Chinese vocabulary quiz in front of X (Twitter).
Answer a few questions correctly and X opens for a while (default: 3 answers, 15 minutes).

Vocabulary: the 500 words of New HSK (2021) Level 1, see [`wordlists/`](wordlists/).

## Question types

- **English → Chinese**: see "to drink", type 喝 (use the Chinese Pinyin keyboard).
- **Chinese → pinyin**: see 喝, type `he1` (or `hē`).
- **Fill in the blank**: 我想＿＿一杯茶。(I want to drink a cup of tea.) → 喝

Missed words come back a couple of questions later and show up more often afterwards (simple spaced repetition).
The quiz only uses words you've marked as known. Under **Choose the words you know** the words are in 23 topic groups:
mark a whole group with **Know all**, or open it to tick single words. **Word list & search** finds any word.

## Install on your phone

1. If an older HanziGate (signed with the retired public key) is installed, uninstall it first: the new key can't update it.
   Then open the repo's **Releases** page on your phone, find **HanziGate (latest from …)**, and download `HanziGate.apk`.
   (Each push rebuilds it. The APK is also attached to every run on the **Actions** tab.)
2. Open the file and allow installing from your browser/files app when asked. Play Protect may warn, since the app isn't from the store; choose install anyway.
3. Open HanziGate → **Accessibility** → Downloaded apps → HanziGate → turn on.
   On Android 13+ it may be greyed out the first time: go back, tap **App info** → ⋮ (top right) → **Allow restricted settings**, then turn it on.
4. Optional: in App info → Battery, choose **Unrestricted** so the phone doesn't stop the service.
5. For typing characters, add **Chinese (Simplified) Pinyin** in Gboard (Settings → Languages). The quiz switches keyboards for you.

If anything breaks, the quiz screen has an **Emergency skip** (30-second wait, then 5 minutes of X).

## KotobaGate (iPhone, Japanese, Instagram)

The same idea for iPhone, as a web page in [`web/`](web/): a JLPT N5 Japanese quiz in front of Instagram.
iOS doesn't let apps block other apps, so the gate is a Shortcuts automation:
opening Instagram runs a shortcut that opens the quiz in Safari unless it was unlocked recently,
and passing the quiz runs a second shortcut that saves the unlock minutes and opens Instagram.

Question types: English → Japanese (kana or kanji), kanji → reading (kana or romaji), and fill in the blank.
Known words are chosen by topic group (26 groups, "Know all" or tick single words); the quiz also has the word list, practice mode, spaced repetition and the emergency skip.

The page is published to GitHub Pages by `.github/workflows/web.yml` from the default branch.
The step-by-step Shortcuts setup is on the page itself (**Setup guide**), with copy buttons. The same steps:

1. **Japanese keyboard:** Settings → General → Keyboard → Keyboards → Add New Keyboard → Japanese.
2. **Shortcut "KotobaGate Unlock"** (Shortcuts → + → rename):
   - ⓘ (Details) → turn on **Show in Share Sheet** → Done. This adds the "Receive input" block, which makes *Shortcut Input* available.
   - **Save File**: touch and hold *File* → **Shortcut Input** (the quiz sends the minutes, e.g. `15`).
     Options (▸): Ask Where to Save off, folder **Shortcuts**, Subpath `KotobaGate/unlock-minutes.txt`, Overwrite If File Exists on.
   - **Open App**: Instagram.
3. **Shortcut "KotobaGate Check"**:
   - **Get File from Folder**: folder Shortcuts, path `KotobaGate/unlock-minutes.txt`, Error If Not Found off.
   - **If** *File* **does not have any value** → **Open URLs** (the quiz address below) → **Stop This Shortcut** → End If.
     Without this, a missing file makes the later date actions stop with an error instead of showing the quiz.
   - **Get Numbers from Input** (input: *File*, via Select Variable).
   - **Get Details of Files**: Detail *Last Modified Date*, input *File* (Select Variable → the File label).
   - **Get Time Between Dates**: *Last Modified Date* and *Current Date*, in **Minutes**.
   - Second **If**: *Time Between Dates* **is less than** *Numbers* (Select Variable → the Numbers label). Leave the If part empty.
   - Under **Otherwise**: **Open URLs** `https://husmer.github.io/projectX/#gate`.
4. **Automation:** Automation tab → + → App → Instagram, *Is Opened*, *Run Immediately* → KotobaGate Check.
5. **Try it:** open Instagram, pass the quiz, tap "Open Instagram", allow Safari to open Shortcuts.

No date is written or read as text: Check compares the file's last-modified time with the minutes inside it.
(The earlier setup saved an ISO date to `unlocked.txt`; on iOS 27 the Check shortcut stopped reading it back,
so Instagram bounced straight back to the quiz. Rebuild both shortcuts with the steps above; the automation can stay.)
Tests: `cd web && node --test`. To try it locally, copy `web/*` and `wordlists/jlpt_n5*.tsv` into one folder and serve it
(`python3 -m http.server`).

## Development

Kotlin + Jetpack Compose, built by GitHub Actions (`.github/workflows/build.yml`).
Logic and word-list checks: `./gradlew testDebugUnitTest`.
APKs are signed with a release key kept in two repository secrets, so every build installs over the last one without losing progress:
`HANZIGATE_KEYSTORE_BASE64` (the PKCS12 keystore, base64) and `HANZIGATE_KEYSTORE_PASSWORD` (alias `hanzigate`).
Without them, CI still builds and tests but signs with a throwaway debug key and skips the release.
(The key that used to be in `app/hanzigate.keystore` was public and is retired; it's still in git history, so never trust an APK signed with it.)
