# Third-party licences and notices

Satr includes the work of others. This folder says what, where it came from, what was changed, and under which licence. These licences cover only the parts listed here, not Satr's own code.

If you host a build of Satr, or pass it on, include this folder with it. `npm run build` does not copy it into `dist`.

## Models, in `public/models`

### Person outlines: `person-*.onnx`, `fast-*.onnx`

All are modified versions of RF-DETR-Seg Small.

| | |
|---|---|
| Original | [Roboflow/rf-detr-seg-small](https://huggingface.co/Roboflow/rf-detr-seg-small), revision `f4dbd7b1421861b638a68ceb50dbde7d64395307`. Code: [roboflow/rf-detr](https://github.com/roboflow/rf-detr) |
| Copyright | Copyright 2025 Roboflow, Inc. |
| ONNX export used for `person-*.onnx` | [Younicorn/rf-detr-seg-small-ONNX](https://huggingface.co/Younicorn/rf-detr-seg-small-ONNX), revision `2890e3b1f940730d992e67a355bedd56cd4dd666`, file `onnx/model.onnx` |
| SHA-256 of that file | `b1eeb8087c84c0249befe815587bd0e08c51e2840839565a412bca8f2cd28066` |
| Licence | Apache License 2.0, stated by both: [RF-DETR-LICENSE.txt](RF-DETR-LICENSE.txt) |

**Changes made for Satr**, by `tools/build_models.py`. Nothing was retrained.

- The input is now RGBA bytes instead of a normalised float tensor.
- Only the best person masks come out, instead of every class.
- The graph was simplified, and some operations and weights were merged.
- `person-f16.onnx` computes in half precision. `person-f32.onnx` computes in full precision and stores its weights in half precision.

The `fast-*.onnx` files were made from Roboflow's original weights at the revision above, by `tools/build_fast_models.py`. Nothing was retrained.

- The picture goes in at 240 or 192 pixels instead of 384, as RGBA numbers, and only the best person masks come out.
- Sorting steps were replaced by arithmetic that runs on a graphics card.
- `fast-*-f16.onnx` and `fast-*-f32.onnx` hold only the graph and the few weights that differ. They read the rest from `person-f16.onnx` and `person-f32.onnx`.
- `fast-240-q8.onnx` stores its weights in 8 bits, and some operations were merged or written out. `fast-192-q8.onnx` reads its weights from that file.

RF-DETR has no NOTICE file. Its source files carry these notices for the work it builds on:

- LW-DETR: Copyright (c) 2024 Baidu. All Rights Reserved.
- Conditional DETR: Copyright (c) 2021 Microsoft. All Rights Reserved.
- DETR: Copyright (c) Facebook, Inc. and its affiliates. All Rights Reserved.
- Deformable DETR: Copyright (c) 2020 SenseTime. All Rights Reserved.
- Hugging Face Transformers: Copyright 2022 The HuggingFace Team. Copyright 2023 The HuggingFace Inc. team. All rights reserved.
- DINOv2: Copyright 2024 Meta Inc. and the HuggingFace Inc. team. All rights reserved.

### Finding faces: `blazeface.json`, `blazeface.bin`

| | |
|---|---|
| Original | MediaPipe BlazeFace, back-facing camera model, by Google. Code: [google-ai-edge/mediapipe](https://github.com/google-ai-edge/mediapipe) |
| Licence of the original | Apache License 2.0, stated in Google's [model card](https://drive.google.com/file/d/1f39lSzU5Oq-j_OXgS67KfN5wNsoeAZ4V/view): [Apache-2.0.txt](Apache-2.0.txt) |
| Converted by | Vladimir Mandic, to TensorFlow.js format, in [Human](https://github.com/vladmandic/human) 3.3.6 |
| Licence of the conversion | MIT, Copyright (c) Vladimir Mandic: [Human-LICENSE.txt](Human-LICENSE.txt) |
| Changes made for Satr | None. The files are identical to those in Human 3.3.6 |

### Reading faces: `faceres.json`, `faceres.bin`

| | |
|---|---|
| Original | HSE_FaceRec_tf, by Andrey Savchenko, HSE University: [av-savchenko/HSE_FaceRec_tf](https://github.com/av-savchenko/HSE_FaceRec_tf), formerly HSE-asavchenko/HSE_FaceRec_tf |
| Licence of the original | Apache License 2.0: [Apache-2.0.txt](Apache-2.0.txt). It names no copyright holder and has no NOTICE file |
| Converted by | Vladimir Mandic, to TensorFlow.js format, in [Human](https://github.com/vladmandic/human) 3.3.6 |
| Licence of the conversion | MIT, Copyright (c) Vladimir Mandic: [Human-LICENSE.txt](Human-LICENSE.txt) |
| Changes made for Satr | None. The files are identical to those in Human 3.3.6 |

## Libraries and type

These are not stored in this repository. `npm install` fetches them, unmodified, and `npm run build` puts them in the built app.

| | Version | Copyright | Licence |
|---|---|---|---|
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | 1.31.1 | Microsoft Corporation | MIT: [licence](ONNX-Runtime-LICENSE.txt), [notices for what it contains](ONNX-Runtime-ThirdPartyNotices.txt) |
| [Human](https://github.com/vladmandic/human) | 3.3.6 | Vladimir Mandic | MIT: [licence](Human-LICENSE.txt) |
| [TensorFlow.js](https://github.com/tensorflow/tfjs), inside Human | 4.22.0 | Copyright 2017 Google LLC | Apache License 2.0: [licence](Apache-2.0.txt) |
| [React](https://github.com/facebook/react), React DOM, Scheduler | 19.3.1, 19.3.1, 0.28.0 | Meta Platforms, Inc. and affiliates | MIT: [licence](React-LICENSE.txt) |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) | 1.66.7 | Vanilagy and contributors | MPL 2.0: [licence](Mediabunny-LICENSE.txt). Its source code is at the link on the left |
| [Vercel Blob](https://github.com/vercel/storage), on the server only | 2.9.0 | Vercel, Inc. | Apache License 2.0: [licence](Apache-2.0.txt) |
| [GSAP](https://github.com/greensock/GSAP), on the home page only | 3.15.1 | GreenSock, Inc. | GreenSock's [standard no-charge licence](https://gsap.com/standard-license). Free to use on websites, commercial ones included. It is not an open source licence |
| [Kufam](https://github.com/originaltype/kufam), on the home page only | 5.3.1 (Fontsource) | The Kufam Project Authors | SIL Open Font License 1.1: [licence](Kufam-LICENSE.txt) |
| [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk) | 5.3.1 (Fontsource) | The Schibsted-Grotesk Project Authors | SIL Open Font License 1.1: [licence](Schibsted-Grotesk-LICENSE.txt) |
