# Store screenshots

Generates the nine 1920x1080 screenshots used in the Microsoft Store listing (`store/screenshots/en`).

```powershell
powershell -ExecutionPolicy Bypass -File tools\store-screenshots\render.ps1
```

Needs Microsoft Edge and Python on the PATH. Use `-Out <folder>` to write somewhere else (for example to compare
before overwriting).

## How it works

- `render.ps1` serves the repository root with `python -m http.server`, then opens `shot.html?scene=<name>` in headless
  Edge once per scene and saves a screenshot.
- `shot.html` seeds **invented sample data** in `localStorage`, loads the real web app (`web/`) in an iframe at the size
  of the desktop window, and zooms it to fill the frame on a dark gradient.
- A small stub stands in for the desktop shell (`window.native`), so the window buttons and the inactivity settings show.

These are **not** captures of the real Windows window: the window frame is drawn by the page. Say so if asked.

## Scenes

| Scene | File | Shows |
|---|---|---|
| `running` | `1-running.png` | Timer at 11 min, daily bar, goal marker |
| `paused` | `2-paused.png` | On a break: the break arc and clock |
| `overtime` | `3-overtime.png` | Over the target: a second ring |
| `summary` | `4-summary.png` | Today's summary and history |
| `idle` | `5-idle-card.png` | "Are you still there?" card |
| `customize` | `6-customize.png` | Card options, colors, theme |
| `settings` | `7-settings.png` | Sound, repetitions, durations |
| `light` | `8-light.png` | Light theme |
| `compact` | `9-compact.png` | Smallest window size |

To add a scene, add it to `$scenes` in `render.ps1` and handle it in `shot.html`. If the UI changes (new default size,
new panels), update the sizes at the top of `shot.html`.
