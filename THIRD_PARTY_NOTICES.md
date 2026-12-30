# Third-Party Notices

Fotobuch is licensed under AGPL-3.0 (see [LICENSE](LICENSE)). It bundles or
downloads the following third-party components and data. Their licenses apply to
those components, not to the Fotobuch source code as a whole.

## Bundled in this repository

| Component | Location | License | Copyright / attribution |
|---|---|---|---|
| MapLibre GL JS and CSS v5.24.2 | `web/assets/maplibre-gl.js`, `web/assets/maplibre-gl.css` | BSD-3-Clause | Copyright (c) 2023, MapLibre contributors. Full text: [`licenses/MapLibre-BSD-3-Clause.txt`](licenses/MapLibre-BSD-3-Clause.txt); upstream: <https://github.com/maplibre/maplibre-gl-js> |
| Country geometry (derived from world-atlas, itself derived from Natural Earth) | `web/assets/countries-50m.geo.json` | ISC (world-atlas) / public domain (Natural Earth) | Copyright 2013–2019 Michael Bostock. Full ISC text: [`licenses/world-atlas-ISC.txt`](licenses/world-atlas-ISC.txt); upstream: <https://github.com/topojson/world-atlas> and <https://www.naturalearthdata.com/>. The file was simplified, split at the antimeridian and had rings normalized for local globe rendering. |
| Inter | `web/assets/inter.woff2` | SIL Open Font License 1.1 | Copyright (c) 2016 The Inter Project Authors (<https://github.com/rsms/inter>). Full text: [`licenses/Inter-OFL-1.1.txt`](licenses/Inter-OFL-1.1.txt) |
| Instrument Serif (regular and italic) | `web/assets/instrument-serif*.woff2`, `server/fonts/InstrumentSerif-*.ttf` | SIL Open Font License 1.1 | Copyright 2022 The Instrument Serif Project Authors (<https://github.com/Instrument/instrument-serif>). Full text: [`licenses/InstrumentSerif-OFL-1.1.txt`](licenses/InstrumentSerif-OFL-1.1.txt) |
| GeoNames `cities1000` dataset | `server/data/geonames/cities1000.txt` | CC BY 4.0 | © GeoNames contributors, <https://www.geonames.org/>. Licensed under <https://creativecommons.org/licenses/by/4.0/>. The unmodified tab-separated dump is used for local place search. |

## Downloaded at runtime or by the user (not committed)

| Component | Obtained via | License / attribution |
|---|---|---|
| Places365 ResNet18 ONNX scene classifier (`resnet18_places365.onnx`, ~44 MB) and labels | `scripts/download-models.sh`, from <https://storage.googleapis.com/ailia-models/places365/resnet18_places365.onnx> and the Places365 categories list | The Places365 pre-trained CNN models are distributed under Creative Commons Attribution (CC BY 4.0) by Bolei Zhou and MIT CSAIL Computer Vision; see <https://github.com/CSAILVision/places365> and <http://places2.csail.mit.edu/>. The ONNX export folder in ailia-models carries the MIT license: [`licenses/Places365-MIT.txt`](licenses/Places365-MIT.txt); see <https://github.com/ailia-ai/ailia-models/tree/master/landmark_classification/places365>. The model and labels are excluded from Git by `.gitignore`. |
| MobileNetV2 / ImageNet ONNX models (optional alternative) | User-supplied | Retain the license of whichever model you download. No such model is included in this repository. |

## Runtime dependencies

The application's JavaScript dependencies are installed from npm according to
`package.json` and `package-lock.json`; the AI worker installs `onnxruntime`,
`Pillow` and `numpy` in its Docker image. These dependencies are not vendored in
this repository and remain under their respective licenses (MIT, Apache-2.0,
BSD-3-Clause, ISC and others as listed in the package metadata). ExifTool is used
via `exiftool-vendored` and is subject to its own Perl Artistic / GPL terms.

## Notes

- The project intentionally uses **exact** SHA-256 duplicate detection; no
  perceptual hashing or external image-similarity services are included.
- Map tiles and geography are served locally; Fotobuch does not call a third-party
  map tile service at runtime.
