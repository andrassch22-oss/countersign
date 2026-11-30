# Countersign

An expense-claims agent for a student organisation. It posts the claims it is sure of, hands the rest to a named person with its reasons, and can undo either.

- **Try it:** https://andrassch22-oss.github.io/countersign/ (runs in the browser; type any claim you like)
- **Watch it:** https://andrassch22-oss.github.io/countersign/docs/demo.mp4 (3 min 25 s, silent, captioned)
- **Hackathon:** "Agents that act. Systems that answer." by Student Chakra. Track 04, Community & operations: *Paperwork people avoid*.
- **Team:** Second Signature

![A frame from the recorded run: a receipt with two totals is handed to a person](docs/demo-frame.png)

## The task

Every student club has a volunteer treasurer who pays members back for small purchases: pizza for volunteers, posters, a room booking. For each one the treasurer reads a message and a receipt, checks the amount, picks a budget line, checks the policy, writes it into the ledger and tells the member. It is dull, it is done late, and it is where clubs lose track of their money.

Countersign takes one claim from messy input to an accountable ledger entry.

- **Who owns the workflow:** the treasurer.
- **What is at stake:** money and budget lines. A wrong posting overspends a line or pays the same receipt twice.
- **How to tell if it is better:** the Ledger tab counts, from the journal, how many claims the agent closed without a person and how many of its postings a person later had to move or undo.

It was built in one afternoon and has not been piloted with a real treasurer. The names and claims in the app are example data.

## What happens to a claim

```
claim -> D1 -> D2* -> D3 -> D4* -> D5 -> D6 -> D7* -> D8 -> post | hand off | return      (* = model call)
```

| | Decision | Kind |
|---|---|---|
| D1 | Is the claim well-formed, from a known member, inside the claim window? | rule |
| D2 | What total and date does the receipt show, and how sure are we? | model (scored extractor) |
| D3 | Does the receipt back the amount and date claimed? | rule |
| D4 | Which budget line? | model (trained classifier) |
| D5 | Does it mention something that is never reimbursed? | rule |
| D6 | Has this receipt been claimed before? | rule |
| D7 | How unusual is it, and does the text try to instruct or pressure? | model (scorecard) |
| D8 | Is the agent permitted to act, and if not, who is? | rule |

Only D8 chooses, and it can choose three things:

- **Post.** Every gate passed and the amount is within the agent's authority (50.00 per claim, 80.00 per person per day). The agent writes the ledger entry. It never releases the payment; a person does.
- **Hand off.** Any gate failed. The claim goes to the treasurer (two approvers above 500.00) with the reasons and the evidence.
- **Return.** The claim cannot be assessed as written. It goes back to the claimant with what to fix.

There is no LLM in this build. `docs/DECISION_MAP.md` says why.

## Where to find what the rules ask for

| Asked for | Where it is |
|---|---|
| A working flow, on input not chosen in advance | The live link above: the Submit tab takes any text. The recorded run is `docs/demo.mp4`, made by `scripts/record-demo.js` driving the built page in an automated browser; its first claim is drawn at random, at recording time, from the held-out descriptions. `docs/DEMO_SCRIPT.md` lists the steps. |
| The decision map | `docs/DECISION_MAP.md`, and the app's **How it decides** tab |
| The accountability layer | `docs/ACCOUNTABILITY.md` |
| Evidence it holds | `docs/EVIDENCE.md`, the app's **Evidence** tab (runs live), `npm test` |
| How it fails | `docs/FAILURE_MODES.md` |
| The build trail | `docs/BUILD_TRAIL.md` and `git log` |

## Evidence in brief

From the last run of `npm run evidence`:

- **25 of 25 cases pass**: 6 normal, 16 written to break it (prompt injection, split claims, a duplicated receipt, a fake total line, a foreign-currency receipt, self-approval, a tampered journal and more), 3 recorded failures.
- **Classifier on 30 held-out descriptions:** 26 right. 14 scored above the 0.85 gate and all 14 were right. The 4 mistakes were all below the gate, so a person would have chosen the line.
- **Leave-one-out on the 132 training examples:** 64 right overall, and 12 of 12 above the gate. This harsher test is the reason the gate is 0.85 and not 0.75.
- **One failure the gates do not catch is kept as a test (F3):** "Snacks for the bus trip to the partner school" is posted to Travel at 0.91 confidence. `docs/FAILURE_MODES.md` says how far that can go and how it is undone.

## What is real and what is not

Real, and tested: the eight decisions, the permissions, the hash-chained journal, the reversal and reclassification paths, the stop button.

Not real yet:

- Receipts are pasted text. The system checks the claim against that text; it cannot tell whether the text is a genuine receipt.
- Identity is a dropdown. There is no login.
- The ledger lives in one browser's storage. Two people do not share it.
- Messages go to a sandbox outbox. Nothing is emailed.
- "Release the payment" writes a journal entry. It does not talk to a bank.

## Run it

Open `index.html` in a browser. No install, no server, no keys. The only thing the page fetches is its fonts; nothing typed into it is sent anywhere.

```
npm test            # 34 tests, Node 18 or later, no dependencies
npm run evidence    # re-run everything and regenerate docs/EVIDENCE.md and docs/DECISION_MAP.md
npm run build       # rebuild index.html from src/
```

## Layout

```
src/engine.js      the decisions, the journal, permissions, undo. No DOM, no network.
src/cases.js       the 25 cases. Run by npm test and by the app's Evidence tab.
src/phrases.js     tuning and held-out descriptions for the classifier.
src/app.js         the screen. Calls the engine and draws what it returns.
src/app.css, src/template.html
index.html         the built single file
tests/             Node test runner files
scripts/           build.js, evidence.js, and record-demo.js (the only one that needs Playwright)
docs/              decision map, accountability layer, evidence, failure modes, build trail, demo script, demo.mp4
```

## How it was built

By Andras (team Second Signature) with Claude, Anthropic's AI model, writing the code in one working session on 30 November 2026. The commits say so. `docs/BUILD_TRAIL.md` has the decisions and the dead ends.

MIT licence.
