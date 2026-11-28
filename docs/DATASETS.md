# Datasets

For a company, the question is "may we ship a product trained on this?" as
much as "how big is it?". Every imported sample carries its licence in its
metadata, so a model's training data can always be traced.

## In use

| Dataset | Content | Licence | Notes |
|---|---|---|---|
| ASL alphabet landmarks (JaspreetSingh-exe) | 59,801 single frames, A–Z + space + del, one hand | MIT | Bootstrap for fingerspelling. One unknown signer, so no unseen-signer test is possible |

## Candidates

| Dataset | Content | Licence | Fit |
|---|---|---|---|
| PopSign ASL v1.0 (Georgia Tech) | 250 isolated ASL signs, 47 signers, video; also the source of Google's Kaggle landmark data | CC BY 4.0 | Good for commercial use with attribution. Best next import for word-level ASL |
| Google ISLR (Kaggle "asl-signs") | Same 250 signs as MediaPipe Holistic landmarks | Kaggle competition rules | Read the competition terms before using it in a product; PopSign is the cleaner route to the same signs |
| NSL dataset, Kolawole et al. (IJCAI 2022), on Lanfrica | 5,000 images, 137 NSL signs incl. alphabet, 20+ signers | Gated, case-by-case, no redistribution | The only NSL data found. Worth requesting for evaluation and research; not a base for an open dataset |
| ASL Citizen (Microsoft Research) | ~84k videos, 2.7k signs | Microsoft Research licence | Check the terms before any commercial use |

## The long-term dataset

No public dataset covers NSL at the needed scale with a licence that
allows redistribution. SignBridge's own contributed NSL recordings,
collected with explicit consent and verified by Deaf signers, are the real
asset. Bricks 2 and 3 build the tools for that.

Nigerian data protection: contribution handling has to follow the Nigeria
Data Protection Act 2023 (lawful basis, purpose limits, deletion on
request). The consent and deletion features in brick 3 should be reviewed
by someone qualified before public launch.
