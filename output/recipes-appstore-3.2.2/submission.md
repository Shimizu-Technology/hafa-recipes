# Håfa Recipes 3.2.2 App Review submission record

Submitted on December 13, 2026 at 00:28:24 UTC with Leon’s approval that day. App Store Connect returned `WAITING_FOR_REVIEW` for both the iOS version and the submission.

## Result

| Item | Verified value |
| --- | --- |
| App | Håfa Recipes, `6755892896` |
| Previous version | 3.2.1 was `READY_FOR_SALE` |
| Version | 3.2.2, `cf46bca4-7133-472a-bd42-122f30eecf68`, moved from `PREPARE_FOR_SUBMISSION` to `WAITING_FOR_REVIEW` |
| Review submission | `910c648d-a53d-4618-99f3-e4bc66facf10`, one item pointing to 3.2.2 before and after submission |
| Build | 133, `97bd7c3f-3008-4468-a347-903a3001ae51`, valid, unexpired and attached |
| Release | Automatic after approval (`AFTER_APPROVAL`), phased release off |

## Verification

- The en-US What’s New text matched all 255 characters of RELEASE_NOTES in mobile/store.config.js on main at `92de477716a519ffab32f38e9c022519f08840d3` (PR #1106).
- SHA-256 comparison verified that the review notes, contact fields, demo account details and sign-in requirement matched 3.2.1. No field values or hashes are recorded here.
- All 12 en-US screenshots carried over from 3.2.1. All were COMPLETE and matched the previous version by display type, ordered checksum and dimensions.

| Display type | Screenshot set | Count |
| --- | --- | --- |
| APP_IPHONE_67 | `3421c928-8fae-48e0-9d82-a1de88f84466` | 6 |
| APP_IPAD_PRO_3GEN_129 | `a24ab94d-cafe-4beb-81c6-1661bc830b19` | 6 |

Apple’s review decision is pending. Coordinate demo password rotation with App Store Connect so the reviewer retains access.
