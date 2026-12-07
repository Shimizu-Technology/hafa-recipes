# Video frame reading evaluation — December 6, 2026

Issue: recipes-p2.05 (#803). Parent plan: #740.

With frame reading on, all 20 imports in the fixed real-import set succeed, up from 16 with it off. Quantity match rises from 65.3% to 74.7%. Model cost goes from $0.0052 to $0.0069 per import, and median import time roughly doubles, from 14.5 s to 28.7 s. No amounts were invented in either run.

## Recommendation for Leon

Keep frame reading on for everyone (it is on in production now, at 8 frames). It turns 4 imports that used to fail into usable drafts, and it is the only thing in phase 2 that moved the worst category: amounts shown on screen went from 7% to 36% matched. The cost is under a cent per import and existing per-user import quotas still cap volume. The price is time. Frames ran on 13 of the 14 video imports but were kept on only 6, so 7 imports paid about 13 extra seconds and $0.003 each for nothing. If import time becomes a complaint, the next step is to narrow when frames run (for example, only when an amount or an ingredient is missing), not to turn them off. Leon made this call on December 6 ("keep frame reading on for everyone"); this report is the evidence behind it.

## What was measured

- **Fixed set:** the same 20 permissioned real imports scored in #799 and #801: 7 music-only, 6 on-screen text, 1 video transcript, 6 caption slideshows. Manifest fingerprint `sha256:f88b0e4d75ff6e7d08ac319769ca9ae346916e60bc242fb40b6ccfff5d9e4e2a`, dataset `hafa-real-imports-v1`, report format `hafa-real-import-eval-v2`. The inputs and full reports stay local and private (`~/.local/share/hafa-evals/803/`). This file holds aggregates only, and case IDs are fixture positions, not users.
- **Code:** `main` at `de57f6a4`. No extraction code changed between that commit and `8fd2a6bc`, where this report was written.
- **Harness:** `api/evals/run_real_import_eval.py` with the shared phase ledger in `api/evals/phase_budget.py`.
- **Settings for both arms:** `gpt-5.6-luna` primary (2 retries), `gpt-5.6-terra` fallback (1 retry), `whisper-1` transcription, vision detail high, images capped at 1600 px, `--max-slide-count 8`, maximum 8 frames per video. Only `video_frame_extraction_enabled` differed.
- **Runs:** control (frames off) at 2026-12-05 14:46 UTC, run `3b472f10…`; frames on at 14:51 UTC, run `afafebeb…`.

## Results

| | Frames off | Frames on | Change |
|---|---:|---:|---:|
| Imports that succeeded | 16 / 20 | 20 / 20 | +4 |
| Quantity match (matched / 95 stated amounts) | 65.3% (62) | 74.7% (71) | +9.5 pts |
| Stated amounts missed | 26 | 16 | −10 |
| Wrong amounts | 7 | 8 | +1 |
| Invented amounts | 0 | 0 | 0 |
| Ingredients found (mean completeness) | 74.8% | 87.8% | +13.0 pts |
| Blank amount rate (blank / ingredients extracted) | 5.7% | 8.2% | +2.6 pts |
| Extra ingredients not in the reference | 17 | 36 | +19 |
| Schema-valid drafts | 80% | 100% | +20 pts |
| Provider calls | 30 | 43 | +13 |
| Model cost, all 20 imports | $0.1041 | $0.1379 | +$0.0337 |
| Model cost per import | $0.0052 | $0.0069 | +33% |
| Median time per import | 14.5 s | 28.7 s | +14.3 s |

The blank rate rises because frames find more ingredients (159 → 195), and some of those have no amount anywhere in the source. Those stay blank and flagged for review, which is the intended behaviour.

The rise in extra ingredients needs a closer look before anyone treats it as invention. 18 of the 19 come from the 4 imports that produced nothing with frames off (`real_music_only_02`, `real_on_screen_text_01`, `_03`, `_06`). An extra ingredient is one the reference doesn't list, which can be a real ingredient shown on screen that the reference missed, or a wrong one.

### By category, against the earlier phase-2 runs

Quantity match on the same fixed set (same fingerprint) and scorer. The #799 and #801 columns come from those runs' local reports.

| Category | Cases | #799 baseline | #801 after | Frames off | Frames on |
|---|---:|---:|---:|---:|---:|
| All | 20 | 64.2% | 64.2% | 65.3% | 74.7% |
| Caption slideshow | 6 | 79.5% | 82.1% | 82.1% | 82.1% |
| Music-only | 7 | 80.6% | 77.8% | 80.6% | 80.6% |
| On-screen text | 6 | 7.1% | 7.1% | 7.1% | 35.7% |
| Video transcript | 1 | 0% | 0% | 0% | 83.3% |

Caption slideshows don't use video frames, so their small per-case moves in both directions are run-to-run noise. Music-only is flat: frames were kept on 2 of those 7 and recovered no extra amounts. One run of 20 cases can't separate a few points from noise; the on-screen and failed-import gains are large enough to read.

### Per import

"Frames used" means the frame-read draft replaced the text draft. A dash means the case had no stated amounts to score, or extracted no ingredients.

| Case | Category | Imported (off → on) | Quantity match (off → on) | Ingredients found (off → on) | Blank amounts (off → on) | Cost (off → on) | Time (off → on) | Frames used |
|---|---|---|---|---|---|---|---|---|
| `real_music_only_01` | music only | yes → yes | 50% → 50% | 89% → 89% | 17% → 0% | $0.0047 → $0.0074 | 24.0 s → 29.3 s | no |
| `real_music_only_02` | music only | no → yes | — → — | 0% → 57% | — → 100% | $0.0224 → $0.0255 | 36.4 s → 47.2 s | yes |
| `real_music_only_03` | music only | yes → yes | 100% → 100% | 93% → 93% | 18% → 18% | $0.0037 → $0.0066 | 18.8 s → 30.9 s | no |
| `real_music_only_04` | music only | yes → yes | 50% → 50% | 86% → 86% | 0% → 0% | $0.0033 → $0.0057 | 14.3 s → 26.0 s | no |
| `real_music_only_05` | music only | yes → yes | 67% → 67% | 85% → 85% | 0% → 0% | $0.0027 → $0.0022 | 15.0 s → 13.2 s | no |
| `real_music_only_06` | music only | yes → yes | 100% → 100% | 100% → 100% | 0% → 0% | $0.0075 → $0.0103 | 18.5 s → 30.0 s | yes |
| `real_music_only_07` | music only | yes → yes | 75% → 75% | 94% → 94% | 0% → 0% | $0.0053 → $0.0078 | 16.1 s → 29.5 s | no |
| `real_on_screen_text_01` | video transcript | no → yes | 0% → 83% | 0% → 81% | — → 7% | $0.0139 → $0.0173 | 13.2 s → 34.4 s | yes |
| `real_on_screen_text_02` | on screen text | yes → yes | 0% → 43% | 100% → 100% | 0% → 0% | $0.0042 → $0.0071 | 14.6 s → 29.1 s | yes |
| `real_on_screen_text_03` | on screen text | no → yes | 0% → 17% | 0% → 58% | — → 14% | $0.0060 → $0.0090 | 12.0 s → 28.4 s | yes |
| `real_on_screen_text_04` | on screen text | yes → yes | 100% → 100% | 93% → 93% | 0% → 0% | $0.0058 → $0.0100 | 21.8 s → 39.6 s | no |
| `real_on_screen_text_05` | on screen text | yes → yes | — → — | 94% → 94% | 0% → 0% | $0.0044 → $0.0076 | 18.1 s → 33.1 s | no |
| `real_on_screen_text_06` | on screen text | no → yes | — → — | 0% → 75% | — → 18% | $0.0060 → $0.0094 | 13.4 s → 34.4 s | yes |
| `real_on_screen_text_07` | on screen text | yes → yes | — → — | 100% → 100% | 0% → 0% | $0.0038 → $0.0064 | 13.3 s → 28.3 s | no |
| `real_caption_slideshow_01` | caption slideshow | yes → yes | 40% → 60% | 100% → 94% | 15% → 15% | $0.0039 → $0.0014 | 18.0 s → 19.9 s | no |
| `real_caption_slideshow_02` | caption slideshow | yes → yes | 75% → 50% | 83% → 78% | 0% → 0% | $0.0014 → $0.0009 | 9.3 s → 9.1 s | no |
| `real_caption_slideshow_03` | caption slideshow | yes → yes | 80% → 80% | 88% → 88% | 17% → 17% | $0.0011 → $0.0006 | 6.2 s → 6.5 s | no |
| `real_caption_slideshow_04` | caption slideshow | yes → yes | 100% → 100% | 100% → 100% | 14% → 14% | $0.0011 → $0.0007 | 6.0 s → 7.2 s | no |
| `real_caption_slideshow_05` | caption slideshow | yes → yes | 100% → 100% | 100% → 100% | 0% → 0% | $0.0015 → $0.0010 | 7.9 s → 8.1 s | no |
| `real_caption_slideshow_06` | caption slideshow | yes → yes | 88% → 100% | 93% → 93% | 18% → 9% | $0.0014 → $0.0010 | 8.5 s → 7.8 s | no |

## Cost ledger

All phase-2 eval entry points share one cumulative ledger (`~/.local/state/hafa-recipes/recipes-p2-eval-budget.json`). Every paid run records a pre-run estimate against the remaining headroom. The worst case reserves every retry, transcription, and the maximum of 8 frames per video.

| When (UTC) | Run | Pre-run estimate, typical / worst case | Headroom before | Fits? | Actual | Settled after |
|---|---|---:|---:|---|---:|---:|
| Dec 5 04:58 | #799 baseline, frames off | $0.18 / $8.84 | $10.00 | yes | $0.1032 | $0.1032 |
| Dec 5 09:37 | #801 after, frames off | $0.18 / $8.84 | $9.90 | yes | $0.1041 | $0.2073 |
| Dec 5 12:03 | #803 frames on, dry run | $0.24 / $16.15 | $9.79 | **no: refused** | $0 | $0.2073 |
| Dec 5 14:44 | Cap raised $10 → $20 (Leon, round-2 Q2; PR #871) | | | | | |
| Dec 5 14:46 | #803 control, frames off | $0.18 / $8.84 | $19.79 | yes | $0.1041 | $0.3115 |
| Dec 5 14:51 | #803 frames on | $0.24 / $16.15 | $19.69 | yes | $0.1379 | $0.4494 |
| Dec 7 | This report and PR | none: no provider calls | $19.55 | | $0 | $0.4494 |

- **Total spent in phase 2:** $0.4494. No reservations are outstanding and the ledger is not halted.
- **Against the original $10 cap from #799:** $9.55 left. The frames-on arm could not run under that cap, because its worst-case reservation ($16.15) was larger than the remaining $9.79, and the harness refused it as designed. Leon then raised the cap to $20.
- **Against the current $20 cap:** $19.55 left.
- **Per import, frames on:** $0.0069 on average. The per-case range was $0.0006 (slideshow) to $0.0255 (a music-only video that failed with frames off).

## On-screen text is the last source

The source order for a video is caption, then spoken audio, then on-screen text. Frames run only after the text draft comes back uncertain or fails, so on-screen text is already the last thing read. This PR closes two gaps in that rule:

- The frame prompt now states the order outright and no longer invites the model to "correct" an amount. On-screen text fills only amounts that the caption and the transcript leave out (prompt version `recipe-video-frames-v4`).
- After the frame read, an amount the caption or spoken draft stated is put back if the frame read changed it, but only when the ingredient matches without ambiguity. Names are compared casefolded, with whitespace collapsed. A name that occurs once in each draft matches by name. A repeated name matches only by component and name, and only when that pair occurs once in each draft; two occurrences of one name in the same component (two salts in Main with different amounts) are skipped. A blank text amount is never copied from another occurrence, so frames can still fill it. The restored ingredient's `quantityEstimate` suggestion is dropped. Renamed ingredients (`rice` → `jasmine rice`) don't match, so the frame amount stands. A repeated name in a renamed or unnamed component doesn't match either; a name that occurs once in each draft still matches whatever its component is called.

Tests in `api/tests/test_video_frame_evidence.py`:

- `test_on_screen_only_amounts_need_frames_and_stay_flagged_without_them`: with frames on, an amount shown only on screen is recovered. With frames off, it stays blank, the draft is low confidence, and review flags `missing_quantity` (`needs_review`). This already held on `main`; the test pins it.
- `test_on_screen_text_fills_blank_amounts_but_never_replaces_stated_ones`: the caption's amount survives a different on-screen one ("2 cups" vs "3 cups", a "2-3 cloves" range, and "2 cloves" vs "1 tbsp"), while a blank salt amount is filled from the screen. This test, and the prompt assertions, fail without the change.
- `test_a_name_stated_once_and_blank_once_keeps_each_occurrence_apart`: a marinade's "2 tbsp soy sauce" neither overwrites the dipping sauce's frame-read "1/4 cup" nor fills its blank. If frames recover nothing, the frame draft isn't adopted.
- `test_a_new_component_sharing_a_name_keeps_its_own_amount`: a glaze found only in the frames keeps its own salt.
- `test_restored_amount_drops_the_frame_reads_stale_estimate`: a restored amount carries no leftover `quantityEstimate`.

The measurement above predates this change. The change can only keep an amount the caption or audio stated, so it can't add invented amounts. It has not been re-measured on the real set: a frames-on re-run reserves $16.15 worst case, which fits the $20 cap but not the $10 cap this task was given.

## Quotas

Frame reading happens inside a single import. Each import request consumes one unit of the existing per-user extraction quota (`consume_extraction_quota` in `api/app/routers/extract.py` and `api/app/routers/recipes.py`) before extraction starts, whether or not frames run. Frames add no new entry point and no way around the quota.

## Runbook gate status

Against the deployment gate in [VIDEO-FRAME-EXTRACTION-RUNBOOK.md](./VIDEO-FRAME-EXTRACTION-RUNBOOK.md):

- **Step 3, on-screen-only fixture recovers a useful draft:** covered by the real set (4 failed imports recovered, on-screen text up from 7% to 36% matched) and by the unit tests above.
- **Step 4, a confident text draft does not invoke frames:** all 6 caption slideshows and one music-only case (`real_music_only_05`) made the same number of provider calls in both arms. The other 13 video imports came back uncertain and did invoke frames.
- **Step 7, record acquisition success, latency, cost, recall, unsupported facts and false-ready rate:** recorded above. Acquisition 16 → 20 of 20, latency +14.3 s median, cost +$0.0017 per import, missed stated amounts 26 → 16, invented amounts 0, extra ingredients 17 → 36. A false-ready rate wasn't measured separately: the scorer's task success, a fully correct draft, stayed at 2 of 20 in both arms.
- **Steps 1, 2, 5, and 6:** runtime binaries, platform canaries, failure paths and temp-file cleanup belong to the production rollout, which had already happened (`VIDEO_FRAME_EXTRACTION_ENABLED=true`). Unit tests cover the failure and cleanup paths. This eval didn't re-check them.
