# Store screenshots

Generates the eight 1920x1080 screenshots used in the Microsoft Store listing, one set per app language
(`store/screenshots/en`, `it`, `fr`, `es`).

```powershell
powershell -ExecutionPolicy Bypass -File tools\store-screenshots\render.ps1
```

Needs Microsoft Edge and Python on the PATH. Use `-Lang en,it` to render only some languages and `-Out <folder>` to
write somewhere else (for example to compare before overwriting). Look at every image before using it.

## How it works

- `render.ps1` serves the repository root with `python -m http.server`, then opens `shot.html?scene=<name>&lang=<lang>`
  in headless Edge once per scene and language and saves a screenshot.
- `shot.html` seeds **invented sample data** in `localStorage`, loads the real web app (`web/`) in an iframe at the size
  of the desktop window, and zooms it to fill the frame on a dark gradient.
- A small stub stands in for the desktop shell (`window.native`), so the window buttons and the inactivity settings show.

These are **not** captures of the real Windows window: the window frame is drawn by the page. Say so if asked.

## Scenes

| Scene | File | Shows |
|---|---|---|
| `running` | `1-running.png` | Timer at 11 min, daily bar, goal marker |
| `light` | `2-light.png` | Light theme |
| `overtime` | `3-overtime.png` | Over the target: a second ring |
| `summary` | `4-summary.png` | Today's summary, daily bar, weeks and months |
| `paused` | `5-paused.png` | On a break: the break arc and clock |
| `idle` | `6-idle-card.png` | "Are you still there?" card |
| `settings` | `7-settings.png` | Sound (a classical melody selected), repetitions, durations |
| `customize` | `8-customize.png` | Card options, automatic start |

The number in the file name is the order in the Store listing.

The timer scenes run the page clock fast (no jumps), because the app treats a clock gap of more than 2 minutes as PC
sleep and pauses; `render.ps1` gives Edge 40 s of virtual time for this.

To add a scene, add it to `$scenes` in `render.ps1` and handle it in `shot.html`. If the UI changes (new default size,
new panels), update the sizes at the top of `shot.html`.
