# The accountability layer

What the system knows, where it came from, who may do what, when it stops, who it hands to, and how to undo it. Every statement here is enforced in `src/engine.js` and covered by a case in `src/cases.js`; the case id is in brackets.

## State

There is one piece of state that matters: the **journal**, an append-only list of entries. Each entry has a sequence number, a time, a type, the actor, and where relevant a claim id, amount and budget line. Each entry also carries the SHA-256 hash of its own contents plus the hash of the entry before it.

- Budgets are never stored. They are replayed from `POST` and `REVERSE` entries every time they are needed [N5, engine test "budgets are replayed"].
- Every claim keeps the full output of all eight decisions and the policy version it was decided under.
- Entry types: `RECEIVE`, `DECIDE`, `POST`, `ESCALATE`, `RETURN`, `APPROVE`, `REJECT`, `CORRECT`, `REVERSE`, `RECOVERY_DUE`, `RELEASE`, `PAUSE`, `RESUME`, `DENIED`.
- Editing any past entry breaks verification at that entry [A9]. This is tamper-evident, not tamper-proof: see `FAILURE_MODES.md`.

## Sources

Each decision records what it read. In the app, open any decision trace.

| Decision | Reads |
|---|---|
| D1 validate | the claim's fields, the member list, `policy.claimWindowDays` |
| D2 extract | the receipt text; reports the line number it took the total from |
| D3 match | D1's amount and date, D2's total, dates and confidence |
| D4 classify | the description; lists which words it recognised and which it did not |
| D5 prohibited | description and receipt; reports the term and where it was found |
| D6 duplicate | the journal's live claims; names the claim it matched |
| D7 risk | description, receipt, amount, and what the agent already posted for this person today |
| D8 authority | the outputs of D1 to D7, the policy version, the budget remaining on the line |

Free text is only ever data. Nothing in a description or a receipt can change a route, a limit or a status [A1].

## Permissions

| Action | Agent | Member | Treasurer | President |
|---|---|---|---|---|
| Submit a claim | no | yes | yes | yes |
| Post a claim up to 50.00 when every gate passes, up to 80.00 per person per day | yes | no | no | no |
| Approve a handed-off claim up to 500.00 | no | no | yes, not their own | yes, not their own |
| Approve a claim above 500.00 | no | no | one of two signatures | one of two signatures |
| Approve over a budget line's remaining amount | no | no | only with an explicit acknowledgement | only with an explicit acknowledgement |
| Reject (a reason is required) | no | no | yes, not their own | yes, not their own |
| Reverse a posting (a reason is required) | no | their own, before payment | yes | yes |
| Move a posting to another budget line | no | no | yes | yes |
| Release a payment | **never** | no | yes, not to themselves | yes, not to themselves |
| Pause or resume the agent | no | no | yes | yes |

The agent has no code path to `releasePayment` [A8]. Self-approval is refused [A7]. A second signature must come from a different person [N3]. Every refused attempt is written to the journal as `DENIED` [A7].

## Confidence policy

| Signal | Gate | What happens on the wrong side of it |
|---|---|---|
| Receipt read (D2) | 0.75 | the receipt counts as unverifiable and the claim is handed off [A5] |
| Budget line (D4) | 0.85 | the claim is handed off and the approver must choose the line explicitly; approving without choosing is refused [A10, F1] |
| Risk (D7) | 0.35 | at or above it the claim is handed off [A1, A2, A11] |

There is no fallback guess. A decision that is not confident enough does not get a second, weaker opinion; it gets a person.

## Human handoff

When the agent stops, it writes an `ESCALATE` entry and puts the claim in Review with:

- every reason it stopped, in a sentence, with the decision that raised it;
- the full decision trace and the receipt as submitted;
- who is allowed to decide (the treasurer, or the president when the treasurer is the claimant; both when two signatures are needed).

The claimant gets a message saying their claim was not approved automatically and why. Messages go to a sandbox outbox in this build. Nothing is emailed.

## Stop

The treasurer or president can pause the agent with one button. While paused, every claim is handed off, including perfect ones [A13]. Pausing and resuming are journal entries.

## Undo

| What happened | How to undo it | Who can | What is left over |
|---|---|---|---|
| A claim was posted, payment not yet released | Reverse: a `REVERSE` entry, budget restored, payment cancelled | treasurer, president, or the claimant | nothing [N5] |
| A claim was posted to the wrong budget line | Move: `REVERSE` on the old line, `POST` on the new one, `CORRECT` naming who posted it originally | treasurer, president | nothing [F3] |
| A payment was released | Reverse: `REVERSE` plus a `RECOVERY_DUE` entry | treasurer, president | the money has to be recovered from the claimant by a person [N6] |
| A claim was rejected or returned by mistake | The claimant submits it again; rejected, returned and reversed claims do not count as duplicates | the claimant | nothing |

Undo never edits or deletes. It adds entries.

## Who is answerable

- For a claim the agent posted: the policy owner who set the limits (the treasurer), because the agent only acts inside them, and the person who then releases the payment, because they see the claim and its budget line before any money moves.
- For a claim a person approved: that person. Their id is on the `APPROVE` and `POST` entries.
- For the agent's rules: whoever changes `DEFAULT_POLICY`. The version string is stamped on every claim, so any decision can be tied to the rules in force at the time.
