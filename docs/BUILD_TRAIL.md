# Build trail

Commits, decisions, dead ends, what was left out, and who could pilot it next. Times are Budapest time on 30 November 2026.

## Who built it and how

Team Second Signature is one person, Andras, a university student. The code and these documents were written by Claude (Anthropic's AI model) in a single working session. Andras registered for the hackathon, decided the problem should be the safest one to finish in an afternoon, created the repository and its hosting, and submits the project. The demo recording was made at his request by an automated browser script (`scripts/record-demo.js`), not by a person at a keyboard. On his instruction Claude also created the team entry and chose the problem within that brief. Every commit is co-authored accordingly. The numbers in `EVIDENCE.md` come from running the code, not from the model's description of it.

The problem was chosen for being finishable and testable in one afternoon: the team asked for the safest self-contained idea in the tracks, and expense claims in a student organisation (track 04, "Paperwork people avoid") was the one with crisp rules, real consequences and an obvious owner.

## Commits

| Commit | Time | What |
|---|---|---|
| `dec02c1` | 15:05 | Project skeleton |
| `504a171` | 15:12 | Decision engine: eight typed decisions, journal, undo |
| `489f8d8` | 15:14 | Recategorise: move a posted claim between budget lines |
| `442b873` | 15:17 | 25 test cases and engine tests |
| `7f5b351` | 15:22 | Browser app and single-file build |
| `4ac2e15` | 15:26 | Category gate raised from 0.75 to 0.85 after leave-one-out |
| `27af12b` | 15:29 | README and the documents in `docs/` |
| `6f4ef84` | 15:30 | Corrections to this file and to the page footer |

Later commits (documents, fixes) are in `git log`.

## Decisions

**No LLM.** The brief says to use one only where language or deeper reasoning earns its place. Going through the workflow, the only language problem is choosing one of six budget lines from a description. A naive Bayes classifier does that in under a millisecond, gives a probability to gate on, can be regression-tested to exact numbers, and cannot be talked into anything. Everything else is arithmetic, lookup or policy. An LLM would earn a place for reading receipt photos; that is out of scope here, and it would still only feed the extractor, never the authority check.

**Authority is one rule, in one place.** D1 to D7 produce typed outputs. Only D8 turns them into a route. This makes "why was this posted" answerable by reading one function.

**The agent cannot move money.** Posting to the ledger is reversible, so the agent may do it inside limits. Releasing a payment is not, so there is no agent code path to it. This also gives every agent posting a human look before it has any effect outside the ledger.

**The prohibited-items rule can only hand off.** Rejecting on a word match was considered and not built. A word list will flag a shop on Wine Street, so a rule with that false-positive rate must not have the power to reject.

**Ambiguous amounts are refused, not interpreted.** "1.250" could be 1.25 or 1250. The parser returns nothing for it and the claimant is asked to write the amount clearly.

**Budgets are replayed, not stored.** A stored balance can drift from the entries. A replayed one cannot.

**One HTML file, no server.** The team had no local toolchain and judges should be able to open a link and type. The cost is real and is declared in `FAILURE_MODES.md`: no login, and the ledger lives in one browser.

**The same cases file runs in Node and in the browser.** What the Evidence tab shows live is the repository's test suite, not a summary of it.

## Dead ends and things that were wrong

1. **A classifier too modest to be useful.** The first temperature setting (1.6) was right on 29 of 30 tuning phrases but above the gate (then 0.70) on only 2, so nearly every claim went to a person. Temperature 0.45 was chosen on the tuning set.

2. **A held-out set that flattered the gate.** With the gate at 0.75 the held-out set showed 18 of 18 confident answers right. Then the evidence script added leave-one-out over the 132 training examples: 64 of 132 right overall, and of 25 above the gate only 20 were right. In each of the five, the word that named the item appeared nowhere else in the training data, so the context words left over (venue, ceremony, stand) decided the line. The gate was raised to 0.85: leave-one-out 12 of 12, tuning 15 of 15, held-out 14 of 14. The price is that fewer claims close without a person. The gate was changed after seeing these sets, so none of them is a clean test of 0.85.

3. **Still wrong above 0.85.** Probing with mixed-context wording keeps finding confident mistakes. Rather than tune them away, one is kept as case F3 and the failure is declared.

4. **A stop-word bug.** Stop words were removed before stemming, so "events" became "event" and slipped through. Found on the first held-out run. Fixing it did not change the scores.

5. **`__proto__` was a member.** The hostile-input test submitted a claim from a claimant called `__proto__`. The member lookup reached `Object.prototype`, found something truthy, and treated it as a known member. All lookups by user-supplied key now go through an own-property check, with a test for claimant ids, approver ids and budget lines.

6. **A true and useless reason.** A 640.00 claim was stopped with, among others, "the agent has already posted 0.00 for this person today". The daily limit now applies only when something was already auto-posted and the claim is small enough to be auto-posted at all.

7. **A confirmation nobody could see.** Walking the demo script in a headless browser showed that undoing a posting under the "Posted" filter removed the claim from the list at once, along with the message saying it had worked. A claim that was just acted on now stays on screen.

## Left out on purpose

- Reading receipt photos. Receipts are pasted text.
- Login and shared storage. Identity is a dropdown; the ledger is per browser.
- Sending email. Messages go to a sandbox outbox shown in the app.
- Currency conversion. Foreign-currency receipts are handed off.
- An outside anchor for the journal's head hash.
- Weekly and per-vendor limits.
- Any language but English in the classifier.

## Who could pilot it next

**Andras** (team Second Signature, GitHub `andrassch22-oss`). He is the contact for this repository and the person who would run a first pilot with a student organisation's treasurer.

What a pilot needs first, in order: a login, a shared store for the journal, the organisation's real budget lines and limits in `DEFAULT_POLICY`, training examples in the language members actually write in, and a receipt photo attached to every claim for the person releasing payment. The measures to watch are in the Ledger tab: the share of claims the agent closes, and the share of its postings a person later moved or undid.
