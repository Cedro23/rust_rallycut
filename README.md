# RallyCut

Turns a day of volleyball footage into one video per match, with only the rallies.
Everything runs on your computer, without any online service. It finds the rallies by itself.

## Install it on Windows

1. Install FFmpeg: `winget install Gyan.FFmpeg`
2. Download the installer (`.exe`) from the [latest release](https://github.com/Cedro23/rust_rallycut/releases/latest) and run it. Windows may warn about an unknown publisher, because the app has no paid certificate.

RallyCut offers new versions by itself when it starts.

## Work on the code

You need Node.js 22, Rust, and the Visual Studio Build Tools with "Desktop development with C++". Then:

```
npm ci
npm run tauri dev
```

To publish a version, change the version number in `package.json`, `src-tauri/tauri.conf.json` and `Cargo.toml`, and push to `main`. GitHub builds, signs and publishes it.

## Use it

1. Create a project and choose the day's video files. They can be moved or copied into its folder. RallyCut makes a light preview of each one, and you can start as soon as the first is ready.
2. Create the first match. Go to where the next one starts and add it, and so on.
3. Click **Mark court** and place the four corners (later on, it's in the match settings, next to the match tabs). Do it again if the camera moves during the match.
4. Click **Find rallies**. When it's done, check the numbers and take the result.
5. Go through the rallies with the up and down arrows, starting with the "To check" list. Fix, delete or add rallies where needed (**S** at the serve, **D** when the ball is dead). "Maybe a rally" is something the search found but doubts: watch it and say yes (**E**) or no (**Del**). Until then it isn't in the video. The list also points out unusually long gaps, where a rally may have been missed. Press **N** at the first rally of each new set. A tie-break is marked in the list, with the change of ends at 8 points. If it's wrong, use the menu of the set: it can mark a tie-break, or move the change of ends to the selected rally. Under "Suggested", confirm serving errors and aces with **E**, or click **No**.
6. Export. A scoreboard shows the sets, the points and who serves, and says who won each point. Team A is the team that serves the first rally. **Only rallies** shows the video as it will be exported. The video ends with the final score over a picture of the match, which is also saved next to it as a thumbnail. Add a logo for each team there; it is kept for the next matches. The chapters for the YouTube description are saved next to the video.

Searches run on whatever is fastest: a graphics card or the processor. **Search speed** in the menu shows which, and compares them all.

A second camera can help: add its files under **Cameras** in the menu. RallyCut lines it up with the main camera by sound, shows both next to each other (keys 0, 1, 2), and searches both. **Find rallies** then compares the main camera alone with all cameras together. The exported video still comes from the main camera.

To help it follow the ball better, choose **Show it the ball** in the menu and click the ball in the pictures it shows. **Save for training** puts your answers in one file, with under a second of video for each picture. That file is for training the ball model; nothing is sent anywhere.

The menu at the top right has the video files, the list of keys, and how accurate the search was. Changes are saved automatically, and your original videos are never modified.

Each project gets a folder of its own, which can be moved or renamed as a whole:

```
2026-12-13 AVL Day 3/
  2026-12-13 AVL Day 3.rallycut   the matches, rallies and corrections
  Footage/                        the original videos, by camera
  Exports/                        finished matches, thumbnails and chapters
  Reports/                        files to share
  Cache/                          previews and search results
```

On the home screen, the menu of a day shows what it takes up and can delete its previews or footage, and it can sort an older project into these folders. Earlier versions of the corrections are kept in `%APPDATA%\RallyCut Backups`, so they survive when the whole folder is deleted.

During an export, allow about twice the size of the finished video in free space.

## How it finds rallies

A small neural network finds the ball in each frame of the preview. The court corners tell where the camera stands, so the flight of the ball between two touches can be rebuilt in 3D. A rally starts with a ball struck from deep in one half towards the other, and lasts as long as flights follow. A second network finds the people twice a second, because everyone stands still before a serve, and the sound is searched for the referee's whistle. Both help where the ball is hidden. The end of a rally is checked with a few decision trees that learned from matches corrected by hand (`tools/train_ends.py`). At the end, more of them look at each rally with the ball, the players and the whistles together (`tools/train_judge.py`): what was probably not a rally becomes a question, and an end that clearly came too late moves forward.

If a match already has rallies, Find rallies compares its result with them and shows how many it found, missed or added, and how far off the times are. Nothing changes until you choose to replace them. The ball positions are stored next to the previews, so changing the sensitivity is instant.

The ball model is VballNetGridV3 by Alexander Sigatchov, under the MIT License, and the people model is YOLOX-Tiny by Megvii, under the Apache License 2.0 (see `crates/core/models/LICENSE.txt`).

## Code

| Folder | What it holds |
|---|---|
| `crates/core` | Video work and the project file. Tests: `cargo test -p rallycut-core` |
| `crates/core/examples/eval.rs` | Scores the detection on a project marked by hand: `cargo run --example eval -p rallycut-core -- project.rallycut` |
| `src` | The interface, in React. Tests: `npm test` |
| `src-tauri` | The desktop window |
| `crates/devserver` | Development only: `cargo run -p rallycut-devserver` with `npm run dev` shows the interface at http://localhost:1420 |
