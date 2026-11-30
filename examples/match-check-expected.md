# Expected result for examples/match-check-input.md

The arithmetic lines below are the real output of `node .claude/skills/check-grant-match/match.mjs 80000 20 ambiguous`. The questions are what the skill's steps call for on this text.

```
Match rule (verbatim): "A 20% match is required."  [section 3, Match]
Basis: ambiguous
grant $80,000, match 20%, basis ambiguous
percent of total project cost: match $20,000, total project cost $100,000 (2000000 cents)
percent of the grant amount: match $16,000, total project cost $96,000 (1600000 cents)
difference between the readings: $4,000. Status: pending clarification.
Assumes no other funding sources.
Status: pending clarification
Questions for the funder:
1. Is the 20% match calculated on total project cost or on the grant amount?
2. How should in-kind contributions be valued and documented to show fair market value?
3. By what date must the match be secured: at application, at award, or by the end of the grant period?
```
