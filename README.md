# Green-Ammonia — HyProfile

`HyProfile_Studio.html` is a self-contained, single-file web application (open it in Chrome or Edge, no installation) for:

| Step | Function |
|---|---|
| Site & Resource | Map / search / coordinates; hourly ERA5 (Open-Meteo) or NASA POWER download; Sandia TMY or single year; P50–P99 statistics. Optional separate wind-farm location (second marker, own weather download, elevation and air density; solar–wind distance shown) |
| Solar PV Design | PVsyst-type loss chain: Perez transposition, row shading, IAM, soiling, bifacial, thermal, DC/inverter/AC/MV/HV/line losses |
| Wind Farm Design | Turbine library or custom curve, shear matrix, air-density correction (IEC 61400-12-1), EYA loss categories |
| RE Profile & Export | Excel template, upload (template / PVsyst E_Grid / CSV), model-ready `Efficiency` workbook export |
| Plant Simulation | JavaScript port of `technical_model.py` (Rev9) hourly dispatch — reproduces the Python results |
| Economics / Sizing Explorer | Screening LCOA / LCOH / IRR, two-parameter sizing maps, tornado sensitivity |
| RE Sizing Check | Drag-and-check sizing of solar MWp, wind MW, BESS energy (MWh) and BESS power (MW) against a constant NH₃-plant load plus electrolyser load. Monthly NH₃ production vs demand (failing months in red) and annual total; average-day chart (solar, wind, into/from BESS, plant use, curtailment, SOC) per month or year; month × hour electrolyser loading; 8760 h chronological dispatch with finite BESS; flat-line hours (supply ≥ set % of load) per month; single-lever fixes; least-cost grid search and feasibility map; **Optimise** button for flat-line ≥ 18–20 h/day at minimum RE OPEX (Lac/day, Lac/month, Lac/yr; BESS priced by capacity charges on MWh and MW plus an optional Rs/kWh discharged); RE cost in Rs/kWh without curtailment (energy used) and with curtailed energy (all RE generated), annual and per month; pinned scenarios; Excel export; apply sizes to Plant Simulation |
| Run report | **Report** button (top bar, Plant and Economics pages): choice of **Technical**, **Financial / economics** or **Techno-economic** report as A4 PDF and/or formatted Excel workbook. Content is data-only (KPIs, tables, figures, inputs); engine warnings are listed as model notes |

Libraries (ECharts 5.5.1, Leaflet 1.9.4, ExcelJS 4.4.0, jsPDF 4.2.1, jsPDF-AutoTable 5.0.9) are embedded, so the file works offline except for map tiles and the weather APIs.

## Rebuilding

Sources are in `app/src`, vendored libraries in `app/vendor`.

```bash
python app/build.py
```
