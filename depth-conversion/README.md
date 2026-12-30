# My First Depth Conversion

A small teaching app that reproduces the "My First Depth Conversion" spreadsheet in plain HTML, CSS and JavaScript. No build step, no dependencies, works offline.

## Run it

Double-click `index.html` (or open it in any modern browser). That is all.

If your browser blocks local files for some reason, serve the folder instead:

```bash
python3 -m http.server 8000
```

and open http://localhost:8000/.

## What it does

* **Time section** – the two interpreted horizons (A and B) in two-way time, exactly as picked in the spreadsheet (`data.js`, exported from columns AK:AN).
* **Depth section** – layer-cake depth conversion using the two interval-velocity sliders:
  `zA = tA × V1 / 2000`, `zB = zA + (tB − tA) × V2 / 2000`.
* **OWC slider** – a flat oil–water contact. Everything on Horizon B above the contact is filled, as in the spreadsheet (`max(0, OWC − zB)`).
* **Closures** – Horizon B is filled to spill with the ends of the line treated as open: each sample fills to the lower of the highest wall to its west and to its east. That leaves a set of pools, each with its own crest, spill point and maximum column, listed in the trap summary. Saddles below a pool's spill are submerged (neighbouring highs merge); saddles above it separate pools. A high at the very end of the line is open and is never a closure. Pools with less than 10 m of column are ignored as noise.
* **Fill largest closure to spill** – sets the single OWC at the spill point of the closure that would hold the most oil.
* **Fill every closure to its own spill** – gives each closure its own contact and refills them all whenever a velocity slider moves.
* With a single OWC, anything below the contact that is connected to the end of the line is drawn hatched: nothing seals it there, so it would have leaked away.
* Markers show the time crest and depth crest of Horizon B so students can see them move apart as the velocities change.
* Hover over either section for a linked crosshair and a readout of times, depths, thicknesses and oil column at that point.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | page layout and controls |
| `style.css` | styling |
| `data.js` | the horizon picks (CDP number, Horizon A TWT, Horizon B TWT); the page shows position as metres along the line at 10 m per CDP |
| `app.js` | depth conversion, closure/spill analysis and SVG rendering |

To use a different line, replace the three arrays in `data.js` (equal length, evenly spaced).
