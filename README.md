# RainBank: Rooftop Rainwater Planner

EVS assignment: *Design a Digital Solution for an Environmental Problem*
Sathwik A Shetty, CSE, RVITM

## The problem

Bengaluru ran badly short of water in 2024. Borewells dried up and people paid for tanker water; the district administration even had to cap tanker prices. At the same time, the city gets around 1,000 mm of rain a year, and most of the rain that falls on rooftops runs straight into storm drains.

Most people never set up rainwater harvesting because they have no idea how much water their roof could give them, or what size tank to buy.

## What RainBank does

1. You find a building on a satellite map and click around its roof.
2. RainBank measures the roof area from the shape you drew.
3. It downloads ten years of daily rainfall for that exact location.
4. It tells you:
   - how many litres the roof can catch in an average year (and in the driest recent year)
   - which tank size makes sense, and what share of your yearly water use it covers
   - how much money that saves compared with tanker water
   - how much extra water could go into a recharge pit to refill groundwater
   - what happens if 1,000 roofs like yours did the same

## How to run it

No installation needed.

1. Unzip the folder.
2. Double-click `index.html`. It opens in your browser (Chrome works best).

If the map or rainfall doesn't load in your browser, open a terminal in the folder and run `python3 -m http.server 8000`, then go to http://localhost:8000.

You need internet for the satellite map, place search and live rainfall data. Without internet it still works: type the roof area under "Your details" and it uses Bengaluru's long-term average rainfall instead.

## How the calculation works

**Water caught.** 1 mm of rain on 1 m² of roof gives 1 litre. So:

```
litres caught = roof area (m²) × rainfall (mm) × runoff coefficient
```

The runoff coefficient is the share of rain that actually reaches the pipe (some splashes off, evaporates or soaks in):

| Roof type | Coefficient |
|---|---|
| Concrete (RCC) flat roof | 0.80 |
| Metal / GI sheet | 0.90 |
| Clay (Mangalore) tiles | 0.80 |
| Asbestos / cement sheet | 0.80 |

Example: a 30 × 40 ft house roof is about 111.5 m². With Bengaluru's average of 1,081 mm and a concrete roof: 111.5 × 1,081 × 0.8 ≈ **96,400 litres a year**.

**Tank size.** The app replays all ten years of rain, one day at a time, for each tank size from 500 L to 5 lakh L:

- rain flows into the tank; anything above its capacity overflows to the recharge pit
- the household then takes its daily need (people × litres per person per day) from whatever is stored

It records how much of the total need was met, and recommends the smallest tank that gives at least 90% of what the biggest tank would. Beyond that point a bigger tank costs more but hardly adds any water, and the "tank size" chart shows this flattening clearly.

**Roof area.** The corner points are projected onto a flat grid around the roof's centre and the shoelace formula gives the area. For a building-sized shape the error is negligible.

## Technology

| Part | What it uses | Why |
|---|---|---|
| Map and roof drawing | Leaflet.js + Esri satellite tiles | Free, light, works in any browser |
| Rainfall data | Open-Meteo Historical Weather API | Free, no API key, daily data for any location |
| Offline fallback | IMD 1991–2020 monthly normals for Bengaluru | Keeps the demo working without internet |
| Charts | Chart.js | Simple, clear charts |
| Place search | Photon / Nominatim (OpenStreetMap) | Free geocoding |
| App | Plain HTML, CSS, JavaScript | Nothing to install, runs from a folder |

## Project files

```
RainBank/
├── index.html    page layout
├── style.css     design (light and dark mode, phone layout)
├── rain.js       all the calculations (area, rainfall summary, tank simulation)
├── app.js        map, drawing, data download, results and charts
├── lib/          Leaflet and Chart.js, stored locally
└── README.md
```

`rain.js` has no page code in it, so the maths can be explained (and tested) on its own.

## 2-minute demo script

1. **Problem (20 s).** "In 2024 Bengaluru ran out of water and people paid ₹600 or more for a 6,000 L tanker. Meanwhile the rain on our roofs goes down the drain."
2. **Find the building (20 s).** Pick *JP Nagar 8th Phase (RVITM area)* from "Jump to an area", or search for the college, and zoom into a campus block.
3. **Draw the roof (20 s).** Press *Draw a roof*, click the corners, click the first corner again. The area appears straight away.
4. **Set it up as a college (15 s).** Change people to the number of students and staff, and litres per person to 45.
5. **Read the result (20 s).** Litres per year, the recommended tank, and the money saved.
6. **Charts (20 s).** Month by month: rain comes from May to November, nothing from December to April. Tank chart: past a point a bigger tank barely helps, so the extra rain should go into a recharge pit.
7. **Scale (5 s).** The blue band: what 1,000 such roofs would collect.

Optional: switch off Wi-Fi and press *Try live data again* to show that it still works on long-term averages.

## Limitations

- The rainfall data is a reanalysis (ERA5-based) on a grid of about 10–25 km, so it represents the area, not one rooftop.
- Runoff coefficients are typical values; real roofs vary with slope, cleanliness and gutters.
- The water-saving figure assumes the stored water replaces tanker water. If it replaces cheaper BWSSB supply, the money saved is lower (the price box can be changed).
- It's a planning estimate, not an engineering design for pipes and filters.

## Future scope

- Detect roof outlines automatically from satellite images using a segmentation model, so nobody has to draw.
- Add groundwater level data to show which areas benefit most from recharge pits.
- Ward-level map showing total harvest potential across Bengaluru.

## Data sources

- Open-Meteo Historical Weather API: https://open-meteo.com/en/docs/historical-weather-api
- Bengaluru monthly rainfall normals 1991–2020 (IMD station data, listed by JMA): https://www.data.jma.go.jp/cpd/monitor/nrmlist/NrmMonth.php?stn=43295
- Runoff coefficient ranges: https://pmc.ncbi.nlm.nih.gov/articles/PMC4897113/table/tab1
- CGWB standard rooftop rainwater harvesting designs (0.8 coefficient for roofs): https://www.cgwb.gov.in/old_website/documents/Standard%20Dessign%20of%20AR%20for%20Delhi.pdf
- Bengaluru 2024 water tanker price cap: https://www.business-standard.com/india-news/karnataka-govt-bans-usage-of-drinking-water-for-car-washing-gardening-124030800167_1.html
- Leaflet (BSD-2), Chart.js (MIT), Esri World Imagery tiles, OpenStreetMap search data
